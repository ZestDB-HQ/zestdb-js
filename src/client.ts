/** connect(), Client, Admin, Pipeline and Transaction. */

import { once } from "node:events";
import { readFileSync } from "node:fs";
import * as net from "node:net";
import * as tls from "node:tls";
import * as errors from "./errors.ts";
import { buildFrame, decodeRow, decodeValue, encodeJson, encodeValue, parseEvent, parseReplies, parseResults, quote, token } from "./protocol.ts";
import {
  DEFAULT_PORT,
  DEFAULT_TIMEOUT,
  MAX_REQUEST_SIZE,
  MAX_USERNAME_LENGTH,
  OBSERVE_TIMEOUT,
  EventType,
  Match,
  Reply,
  Role,
  parseInfo,
  type ClientInfo,
  type ConfigParam,
  type Duration,
  type Event,
  type Info,
  type Position,
  type ReloadResult,
  type ScriptList,
  type SlowCommand,
  type Timestamp,
  type User,
  type Value,
} from "./types.ts";

type Convert<T> = (reply: Reply) => T;
/** What a command gives: a Promise of its result on a Client, the pipeline itself on a Pipeline. */
export type Out<P, T> = [P] extends [never] ? Promise<T> : P;

const SCRIPT_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const FORBIDDEN_IN_USERNAME = /[."\\\s]/;
const MATCHES: readonly string[] = Object.values(Match);
const EVENT_TYPES: readonly string[] = Object.values(EventType);
/** Codes whose `response` holds the Lua error message. */
const MESSAGE_CODES: ReadonlySet<number> = new Set([600, 603, 604]);

// --- argument checks -----------------------------------------------------------------------------

/** A non-empty string without whitespace: the server splits commands on whitespace. */
function word(value: unknown, what: string): string {
  if (typeof value !== "string") throw new TypeError(`${what} must be a string, not ${typeof value}`);
  if (!value || /\s/.test(value)) {
    throw new RangeError(`${what} must be non-empty and hold no whitespace: ${JSON.stringify(value)}`);
  }
  return value;
}

function positiveInt(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new TypeError(`${what} must be an integer, not ${String(value)}`);
  }
  if (value <= 0) throw new RangeError(`${what} must be positive: ${value}`);
  return value;
}

function seconds(duration: Duration): number {
  return positiveInt(duration, "duration");
}

function millis(when: Timestamp): number {
  return positiveInt(when instanceof Date ? when.getTime() : when, "timestamp");
}

function username(name: unknown): string {
  if (typeof name !== "string") throw new TypeError(`username must be a string, not ${typeof name}`);
  const length = [...name].length;
  if (length < 1 || length > MAX_USERNAME_LENGTH || FORBIDDEN_IN_USERNAME.test(name)) {
    throw new RangeError(
      `invalid username ${JSON.stringify(name)}: 1 to 64 characters, no '.', whitespace, quote or backslash`,
    );
  }
  return name;
}

function pattern(match: Match | string | null | undefined, pattern: string | null | undefined, optional = false): string {
  if (optional && match == null && pattern == null) return "";
  if (match == null || pattern == null) throw new RangeError("match and pattern go together");
  if (!MATCHES.includes(match)) throw new RangeError(`invalid match ${JSON.stringify(match)}: one of ${MATCHES.join(", ")}`);
  return ` ${match} ${word(pattern, "pattern")}`;
}

function observeCommand(match: Match, keys: string, { on = null, resume = null }: ObserveOptions): string {
  let command = `observe${pattern(match, keys)}`;
  if (on !== null) {
    const kinds = typeof on === "string" ? [on] : on;
    for (const kind of kinds) {
      if (!EVENT_TYPES.includes(kind)) {
        throw new RangeError(`invalid event type ${JSON.stringify(kind)}: one of ${EVENT_TYPES.join(", ")}`);
      }
    }
    command += ` on ${kinds.join(" ")}`;
  }
  if (resume !== null) command += ` from ${word(resume.historyId, "historyId")} ${resume.seq}`;
  return command;
}

function limit(limit: number | null | undefined): string {
  return limit == null ? "" : ` lim ${positiveInt(limit, "limit")}`;
}

function prefixWord(prefix: string | null | undefined): string {
  return prefix == null ? "" : ` ${word(prefix, "keyPrefix")}`;
}

function page(options: PageOptions): string {
  const { between, after } = options;
  let text = between == null ? "" : ` between ${word(between[0], "between")} ${word(between[1], "between")}`;
  text += limit(options.limit);
  if (after != null) text += ` after ${word(after, "after")}`;
  return options.reverse ? `${text} rev` : text;
}

function expectedText(expected: unknown): string {
  if (typeof expected !== "string" && !(expected instanceof Uint8Array)) {
    throw new TypeError("expected must be a string or a Uint8Array: the server compares the stored text byte for byte");
  }
  return quote(encodeValue(expected));
}

function amount(amount: unknown): string {
  if (typeof amount === "bigint" || (typeof amount === "number" && Number.isInteger(amount))) return String(amount);
  throw new TypeError(`amount must be an integer, not ${String(amount)}`);
}

function scriptName(name: unknown): string {
  if (typeof name !== "string" || !SCRIPT_NAME.test(name)) {
    throw new RangeError(`invalid script name ${JSON.stringify(name)}: 1 to 64 letters, digits, '_' or '-'`);
  }
  return name;
}

// --- reply conversions ---------------------------------------------------------------------------

function value(reply: Reply): Value {
  const response = reply.response;
  return (typeof response === "string" ? decodeValue(response) : response) as Value;
}

/** The value of the reply, or the default for the codes that the command accepts. */
function valueOr({ default: fallback = null, raw = false }: GetOptions): Convert<Value> {
  return (r) => (r.code !== 0 ? fallback : raw && !Buffer.isBuffer(r.response) ? r.rawResponse : value(r));
}

// shortcut: integers beyond Number.MAX_SAFE_INTEGER lose precision; return bigint if counters get that large
function int(reply: Reply): number {
  const response = reply.response;
  if (typeof response === "number") return response;
  if (typeof response === "string" && response.trim()) return Number(response);
  return reply.affectedRows;
}

const none = (): null => null;
const found = (reply: Reply): boolean => reply.code === 0;
const rows = (reply: Reply): number => reply.affectedRows;

function list(reply: Reply): any[] {
  return Array.isArray(reply.response) ? reply.response : [];
}

function dict(reply: Reply): Record<string, any> {
  const response = reply.response;
  return typeof response === "object" && response !== null && !Array.isArray(response)
    ? (response as Record<string, any>)
    : {};
}

function entries(reply: Reply): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const item of list(reply)) {
    for (const [key, v] of Object.entries(item)) out[key] = decodeRow(v as string | { base64: string });
  }
  return out;
}

function makeError(reply: Reply, command: string | null): errors.ZestError {
  const message = MESSAGE_CODES.has(reply.code) && typeof reply.response === "string" ? reply.response : "";
  return new (errors.errorForCode(reply.code))(message, {
    code: reply.code,
    response: reply.response,
    affectedRows: reply.affectedRows,
    command,
  });
}

function finish<T>(reply: Reply, command: string, convert: Convert<T>, accept: readonly number[]): T {
  if (reply.code !== 0 && !accept.includes(reply.code)) throw makeError(reply, command);
  return convert(reply);
}

// --- commands ------------------------------------------------------------------------------------

export interface GetOptions {
  /** Returned when the key does not exist or has expired. A stored `null` also gives null. */
  default?: Value;
  /** Return the stored text exactly, without JSON decoding. */
  raw?: boolean;
}

export interface SetOptions {
  /** Expire the key after this many seconds (`setex`). */
  ttl?: Duration | null;
  /** Expire the key at this date (`setexat`). */
  expireAt?: Timestamp | null;
}

export interface LimitOptions {
  /** Act on at most `limit` keys. */
  limit?: number | null;
}

export interface UserOptions {
  /** Limit the user to the keys that start with it, such as `app1:`; null for every key. */
  keyPrefix?: string | null;
}

export interface PageOptions extends LimitOptions {
  /** Return only the keys that sort after this one, or before it with `reverse`: the last key of the previous page. */
  after?: string | null;
  /** Return only the keys from the first one to the second one, both included. */
  between?: readonly [string, string] | null;
  /** Return the last keys first; with `limit`, the `limit` largest ones. */
  reverse?: boolean;
}

/**
 * The regular commands. A Client runs each one and resolves its result; a Pipeline queues it and
 * returns itself. Arguments are checked before anything is sent.
 */
export abstract class Commands<P = never> {
  /** @internal Build the command, then run it (Client) or queue it (Pipeline). */
  abstract _run<T>(build: () => string, convert: Convert<T>, accept?: readonly number[]): Out<P, T>;

  // Reads

  /**
   * Return the value of `key`.
   *
   * Stored text that is valid JSON comes back decoded (`"42"` gives 42, an object gives an object);
   * any other text comes back as a string, and a value that is not UTF-8 as a Buffer.
   */
  get(key: string, options: GetOptions = {}): Out<P, Value> {
    return this._run(() => `get ${word(key, "key")}`, valueOr(options), [200]);
  }

  /** Return true if `key` exists and has not expired. */
  exists(key: string): Out<P, boolean> {
    return this._run(
      () => `exists ${word(key, "key")}`,
      (r) => r.response === true || r.response === "true",
    );
  }

  /**
   * Return true if the stored text of `key` equals `expected`, byte for byte. With `null`, return true
   * if the key does not exist. Changes nothing.
   */
  check(key: string, expected: string | Uint8Array | null): Out<P, boolean> {
    return this._run(
      () => `check ${word(key, "key")} ${expected === null ? "absent" : expectedText(expected)}`,
      found,
      [200, 207, 208],
    );
  }

  /**
   * Return the seconds left before `key` expires, rounded up.
   *
   * Returns TTL_PERSISTENT (-1) for a key without a TTL and TTL_MISSING (-2) for a missing key.
   */
  ttl(key: string): Out<P, number> {
    return this._run(() => `ttl ${word(key, "key")}`, int);
  }

  /** Return the number of live keys, or of the keys matching `pattern`. Give both `match` and `pattern`, or neither. */
  count(match?: Match | string | null, pattern_?: string | null): Out<P, number> {
    return this._run(() => `count${pattern(match, pattern_, true)}`, int);
  }

  /** Return the live keys, sorted, or the keys matching `pattern`. `limit` keeps only the smallest keys. */
  keys(match?: Match | string | null, pattern_?: string | null, options: PageOptions = {}): Out<P, string[]> {
    return this._run(() => `keys${pattern(match, pattern_, true)}${page(options)}`, list);
  }

  /**
   * Return the entries whose key matches `pattern`, values decoded like `get()`. `limit` keeps only the
   * smallest keys. With `null` for `match` and `pattern`, give one of the options.
   */
  getBy(match?: Match | string | null, pattern_?: string | null, options: PageOptions = {}): Out<P, Record<string, Value>> {
    return this._run(() => `getby${pattern(match, pattern_, true)}${page(options)}`, entries);
  }

  /**
   * Return the part of the JSON value of `key` at `pointer`, a JSON Pointer such as `/address/city` or
   * `/tags/0` (`""` is the whole document). `default` is returned when the key or that part does not
   * exist; with `raw`, the JSON text is returned as is (a string keeps its quotes).
   *
   * @throws InvalidPointerError `pointer` does not start with `/`, or has a `~` not followed by `0` or `1`.
   * @throws NotJsonError The value of `key` is not JSON.
   */
  jget(key: string, pointer: string, options: GetOptions = {}): Out<P, Value> {
    return this._run(() => `jget ${word(key, "key")} ${quote(pointer)}`, valueOr(options), [200, 213]);
  }

  /**
   * Return the entries whose JSON holds `value` at `pointer`, sorted by key, without reading the others.
   * The server needs an index: an entry of its `JsonIndexes` with this `prefix` and this `pointer`.
   *
   * `value` is a string, a number, a boolean or null. Like in `jset()`, `"42"` is a text.
   *
   * @throws IndexNotFoundError The server has no such index.
   */
  jfind(prefix: string, pointer: string, value: Value, options: PageOptions = {}): Out<P, Record<string, Value>> {
    return this._run(
      () => `jfind ${word(prefix, "prefix")} ${quote(pointer)} ${quote(encodeJson(value))}${page(options)}`,
      entries,
    );
  }

  /** Return the database summary. Allowed to the read role. */
  info(): Out<P, Info> {
    return this._run(() => "info", (r) => parseInfo(dict(r)));
  }

  /** Return the server's help text. */
  help(): Out<P, string> {
    return this._run(() => "help", (r) => String(r.response));
  }

  // Writes

  /**
   * Store `value` under `key`, replacing any previous value and TTL. A string is stored as is, and a
   * Uint8Array too; any other value as JSON.
   *
   * @throws RangeError Both `ttl` and `expireAt` are given.
   */
  set(key: string, value: Value, options: SetOptions = {}): Out<P, null> {
    const { ttl = null, expireAt = null } = options;
    return this._run(() => {
      const k = word(key, "key");
      const data = quote(encodeValue(value));
      if (ttl !== null && expireAt !== null) throw new RangeError("give ttl or expireAt, not both");
      if (ttl !== null) return `setex ${k} ${seconds(ttl)} ${data}`;
      if (expireAt !== null) return `setexat ${k} ${millis(expireAt)} ${data}`;
      return `set ${k} ${data}`;
    }, none);
  }

  /**
   * Store `value` under `key` only if the key does not exist. With `ttl`, the key expires after this
   * many seconds. Return true if the key was created.
   */
  setnx(key: string, value: Value, options: Pick<SetOptions, "ttl"> = {}): Out<P, boolean> {
    const { ttl = null } = options;
    return this._run(
      () => `setnx ${word(key, "key")} ${quote(encodeValue(value))}${ttl === null ? "" : ` ex ${seconds(ttl)}`}`,
      found,
      [207],
    );
  }

  /**
   * Replace the value of `key` with `newValue` only if the stored text equals `expected`, byte for
   * byte. The TTL is kept. Return true if the value was replaced.
   */
  cas(key: string, expected: string | Uint8Array, newValue: Value): Out<P, boolean> {
    return this._run(
      () => `cas ${word(key, "key")} ${expectedText(expected)} ${quote(encodeValue(newValue))}`,
      found,
      [208],
    );
  }

  /**
   * Atomically add `amount` to the integer stored at `key` and return the result. A missing key
   * counts as 0; the TTL is kept.
   */
  incr(key: string, amount_: number | bigint = 1): Out<P, number> {
    return this._run(() => `incr ${word(key, "key")} ${amount(amount_)}`, int);
  }

  /**
   * Atomically subtract `amount` from the integer stored at `key` and return the result. A missing
   * key counts as 0; the TTL is kept.
   */
  decr(key: string, amount_: number | bigint = 1): Out<P, number> {
    return this._run(() => `decr ${word(key, "key")} ${amount(amount_)}`, int);
  }

  /** Delete `key`. Return true if it existed. */
  delete(key: string): Out<P, boolean> {
    return this._run(() => `del ${word(key, "key")}`, found, [200]);
  }

  /**
   * Delete `key` only if the stored text equals `expected`, byte for byte. Return true if it was
   * deleted, false if the value differed or the key did not exist.
   */
  deleteIf(key: string, expected: string | Uint8Array): Out<P, boolean> {
    return this._run(() => `delif ${word(key, "key")} ${expectedText(expected)}`, found, [200, 208]);
  }

  /** Delete `key` and return the value it had, decoded like `get()`: only one client gets it. */
  getdel(key: string, options: GetOptions = {}): Out<P, Value> {
    return this._run(() => `getdel ${word(key, "key")}`, valueOr(options), [200]);
  }

  /**
   * Return the value of `key`, decoded like `get()`, and make it expire after `duration` seconds: a
   * session that lasts as long as it is used. Needs the write role.
   */
  getex(key: string, duration: Duration, options: GetOptions = {}): Out<P, Value> {
    return this._run(() => `getex ${word(key, "key")} ${seconds(duration)}`, valueOr(options), [200]);
  }

  /**
   * Delete the first key matching `pattern`, or up to `limit` of them, and return their entries: two
   * clients never get the same key. An empty object means that no key is left. The entries are lost if the
   * reply never arrives. With `null` for `match` and `pattern`, give one of the options.
   *
   * @throws ReadFailedError A value is damaged on the server's disk: nothing was deleted, and `response` holds its key.
   * @throws ScriptingError An `after` trigger failed: the keys are deleted, and `response` holds their entries.
   */
  take(match?: Match | string | null, pattern_?: string | null, options: PageOptions = {}): Out<P, Record<string, Value>> {
    return this._run(
      () => `take${pattern(match, pattern_, true)}${page({ ...options, limit: options.limit ?? 1 })}`,
      entries,
    );
  }

  /**
   * Store `newValue` under `key` like `set()`, removing any TTL, and return the value it replaced,
   * decoded like `get()`. `default` is returned when the key did not exist, or held an empty value.
   */
  getset(key: string, newValue: Value, options: GetOptions = {}): Out<P, Value> {
    const convert = valueOr(options);
    return this._run(
      () => `getset ${word(key, "key")} ${quote(encodeValue(newValue))}`,
      (r) => (r.rawResponse === "" ? (options.default ?? null) : convert(r)),
    );
  }

  /**
   * Replace or add the part of the JSON value of `key` at `pointer` (`/tags/-` appends to the array
   * `tags`). The rest and the TTL are kept. Unlike in `set()`, a string is a JSON string too: `"42"`
   * stays a text. Return false if the key, or the parent of that part, does not exist.
   *
   * @throws InvalidPointerError `pointer` does not start with `/`, or has a `~` not followed by `0` or `1`.
   * @throws NotJsonError The value of `key` is not JSON.
   */
  jset(key: string, pointer: string, newValue: Value): Out<P, boolean> {
    return this._run(
      () => `jset ${word(key, "key")} ${quote(pointer)} ${quote(encodeJson(newValue))}`,
      found,
      [200, 213],
    );
  }

  /**
   * Delete the part of the JSON value of `key` at `pointer`. The rest and the TTL are kept. Return false
   * if the key or that part does not exist.
   *
   * @throws InvalidPointerError `pointer` is empty (use `delete()`), does not start with `/`, or has a `~`
   *   not followed by `0` or `1`.
   * @throws NotJsonError The value of `key` is not JSON.
   */
  jdel(key: string, pointer: string): Out<P, boolean> {
    return this._run(() => `jdel ${word(key, "key")} ${quote(pointer)}`, found, [200, 213]);
  }

  /**
   * Atomically add `amount` to an integer of the JSON value of `key` and return the result. A missing
   * field counts as 0; the rest and the TTL are kept.
   *
   * @throws KeyNotFoundError The key does not exist.
   * @throws PathNotFoundError The parent of that field does not exist.
   * @throws NotAnIntegerError The field is not a 64-bit integer.
   */
  jincr(key: string, pointer: string, amount_: number | bigint = 1): Out<P, number> {
    return this._run(() => `jincr ${word(key, "key")} ${quote(pointer)} ${amount(amount_)}`, int);
  }

  /** Make `key` expire after `seconds`. Return false if the key does not exist. */
  expire(key: string, duration: Duration): Out<P, boolean> {
    return this._run(() => `expire ${word(key, "key")} ${seconds(duration)}`, found, [200]);
  }

  /** Make `key` expire at `when`. Return false if the key does not exist. */
  expireat(key: string, when: Timestamp): Out<P, boolean> {
    return this._run(() => `expireat ${word(key, "key")} ${millis(when)}`, found, [200]);
  }

  /** Remove the TTL of `key`. Return false if the key does not exist. */
  persist(key: string): Out<P, boolean> {
    return this._run(() => `persist ${word(key, "key")}`, found, [200]);
  }

  /** Store `value` in every key matching `pattern` and return how many keys changed. Each key keeps its TTL. */
  setBy(match: Match | string, pattern_: string, value: Value, options: LimitOptions = {}): Out<P, number> {
    return this._run(
      () => `setby${pattern(match, pattern_)} ${quote(encodeValue(value))}${limit(options.limit)}`,
      rows,
    );
  }

  /** Delete every key matching `pattern` and return how many were deleted. */
  deleteBy(match: Match | string, pattern_: string, options: LimitOptions = {}): Out<P, number> {
    return this._run(() => `delby${pattern(match, pattern_)}${limit(options.limit)}`, rows);
  }

  // Lua

  /**
   * Run a Lua function registered by a script and return its result, decoded like `get()`. Each
   * argument is sent as a string; a non-string argument is converted to JSON first.
   */
  call(fn: string, ...args: Value[]): Out<P, Value> {
    return this._run(() => `call ${word(fn, "function")}${args.map((a) => " " + quote(encodeValue(a))).join("")}`, value);
  }
}

interface Runner<P> {
  _run<T>(build: () => string, convert: Convert<T>, accept?: readonly number[]): Out<P, T>;
}

/** Commands that need the admin role. They run through the client or pipeline that owns them. */
export class AdminCommands<P = never> {
  readonly #owner: Runner<P>;
  readonly #client: Client;

  constructor(owner: Runner<P>, client: Client) {
    this.#owner = owner;
    this.#client = client;
  }

  #run<T>(build: () => string, convert: Convert<T>, accept?: readonly number[]): Out<P, T> {
    return this.#owner._run(build, convert, accept);
  }

  #warnPassword(): void {
    if (!this.#client.tls) {
      process.emitWarning(new errors.InsecureConnectionWarning("a password is sent without TLS"));
    }
  }

  // Users

  /** Create a user. The password travels in the command: without TLS, this warns. */
  userAdd(name: string, password: string, role: Role | string = Role.WRITE, options: UserOptions = {}): Out<P, null> {
    return this.#run(() => {
      const command = `user add ${username(name)} ${quote(password)} ${word(String(role), "role")}${prefixWord(options.keyPrefix)}`;
      this.#warnPassword();
      return command;
    }, none);
  }

  /** Change a user's password and close its open connections. Without TLS, this warns. */
  userPasswd(name: string, password: string): Out<P, null> {
    return this.#run(() => {
      const command = `user passwd ${username(name)} ${quote(password)}`;
      this.#warnPassword();
      return command;
    }, none);
  }

  /** Change a user's role; its open connections get it from their next command. */
  userRole(name: string, role: Role | string): Out<P, null> {
    return this.#run(() => `user role ${username(name)} ${word(String(role), "role")}`, none);
  }

  /**
   * Limit a `read` or `write` user to the keys that start with `keyPrefix`, such as `app1:`, or lift the
   * limit with null. Closes its open connections.
   */
  userPrefix(name: string, keyPrefix: string | null): Out<P, null> {
    return this.#run(() => `user prefix ${username(name)}${prefixWord(keyPrefix)}`, none);
  }

  /** Delete a user and close its open connections. */
  userDel(name: string): Out<P, null> {
    return this.#run(() => `user del ${username(name)}`, none);
  }

  /** Return the users and their roles, sorted by name. */
  users(): Out<P, User[]> {
    return this.#run(() => "user ls", (r) => list(r).map((u): User => ({ name: u.user, role: u.role, keyPrefix: u.keyPrefix ?? null })));
  }

  // Connections

  /** Return the open connections to the server, the oldest first. */
  clients(): Out<P, ClientInfo[]> {
    return this.#run(() => "clients", (r) => list(r) as ClientInfo[]);
  }

  /**
   * Close a connection at once, whatever it is doing, by the `id` of its `ClientInfo`. The client may
   * connect again. Return false if no open connection has this id.
   */
  clientsKill(id: number): Out<P, boolean> {
    return this.#run(() => `clients kill ${positiveInt(id, "id")}`, found, [313]);
  }

  // Slow commands

  /** Return the latest commands slower than the server's `SlowLogThreshold`, the newest first. */
  slowlog(): Out<P, SlowCommand[]> {
    return this.#run(() => "slowlog", (r) => list(r).map((c): SlowCommand => ({ ...c, time: new Date(c.time) })));
  }

  /** Forget the slow commands. Return how many there were. */
  slowlogClear(): Out<P, number> {
    return this.#run(() => "slowlog clear", rows);
  }

  // Scripts

  /**
   * Save a Lua script as `<DbPath>/scripts/<name>.lua` and register what it defines. A script of the
   * same name is replaced; if the new one fails to load, the old one stays.
   */
  scriptLoad(name: string, code: string): Out<P, null> {
    return this.#run(() => `script load ${scriptName(name)} ${quote(code)}`, none);
  }

  /** Reload `<DbPath>/scripts/<name>.lua` after editing it on disk, or the whole folder without a name. */
  scriptReload(name?: string | null): Out<P, ReloadResult> {
    return this.#run(
      () => (name == null ? "script reload" : `script reload ${scriptName(name)}`),
      (r) => {
        const data = dict(r);
        return { loaded: [...(data.loaded ?? [])], failed: [...(data.failed ?? [])] };
      },
    );
  }

  /** Delete a script with its functions and triggers. */
  scriptDel(name: string): Out<P, null> {
    return this.#run(() => `script del ${scriptName(name)}`, none);
  }

  /** Return the loaded scripts, functions and triggers. */
  scripts(): Out<P, ScriptList> {
    return this.#run(() => "script ls", (r) => {
      const data = dict(r);
      return {
        scripts: [...(data.scripts ?? [])],
        functions: [...(data.functions ?? [])],
        triggers: [...(data.triggers ?? [])],
      };
    });
  }

  // Configuration

  /** Return the active configuration, as the server sends it. */
  getConfig(): Out<P, Record<string, any>> {
    return this.#run(() => "gcfg", dict);
  }

  /**
   * Change a configuration parameter at once; the server also writes it to `config.yaml`. A boolean
   * is sent as `true` / `false`, anything else with `String()`; no whitespace.
   *
   * @throws WriteFailedError `config.yaml` could not be written: the change only lasts until the next restart.
   */
  setConfig(param: ConfigParam | string, value: string | number | boolean): Out<P, null> {
    return this.#run(() => `scfg ${word(String(param), "param")} ${word(String(value), "value")}`, none);
  }

  /**
   * Reload the configuration from `config.yaml`.
   *
   * @throws ConfigNotReloadableError It changes a setting that needs a restart; the current configuration is kept.
   */
  reload(): Out<P, null> {
    return this.#run(() => "reload", none);
  }

  /** Force in-memory data to disk and clear the WAL. */
  flush(): Out<P, null> {
    return this.#run(() => "flush", none);
  }

  // Archives

  /** Create a zip archive of the database. Its name is not returned: use `listSaves()` or `info().lastArchive`. */
  save(): Out<P, null> {
    return this.#run(() => "save", none);
  }

  /** Return the archive file names, oldest first. */
  listSaves(): Out<P, string[]> {
    return this.#run(() => "lsaves", list);
  }

  /** Replace the whole database with an archive from `listSaves()`. Everything written since it is lost. */
  restore(archive: string): Out<P, null> {
    return this.#run(() => `restore ${word(archive, "archive")}`, none);
  }
}

/**
 * The admin commands, reached as `client.admin`; they share the client's connection. They need the
 * admin role: a user without it gets PermissionDeniedError on the first call. If the server cannot
 * write its `config.yaml`, the `user...` commands change nothing and reject with WriteFailedError.
 */
export class Admin extends AdminCommands {}

/** The admin commands of a pipeline, reached as `pipeline.admin`: each one queues and returns the pipeline. */
export class PipelineAdmin extends AdminCommands<Pipeline> {}

// --- connection ----------------------------------------------------------------------------------

/** Map a socket or TLS error to a zestdb error. */
function wrapIoError(err: unknown, context: string, tlsStage = false): errors.ZestError {
  if (err instanceof errors.ZestError) return err;
  const e = err as NodeJS.ErrnoException;
  if (tlsStage) return new errors.TLSError(`${context}: ${e.message}`);
  if (e.code === "ETIMEDOUT") return new errors.TimeoutError(`${context}: timed out`);
  return new errors.ConnectionError(`${context}: ${e.message}`);
}

const noop = (): void => {};

/** One authenticated socket: sends a frame and collects the replies to it. */
class Connection {
  readonly socket: net.Socket;
  dead = false;
  #chunks: Buffer[] = [];
  #pending: { count: number; resolve: (r: Reply[]) => void; reject: (e: Error) => void } | null = null;
  #context = "request failed";
  #error: unknown = null;

  constructor(socket: net.Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.#onData(chunk));
    socket.on("error", (err) => {
      this.#error = err;
    });
    socket.on("close", () => {
      this.dead = true;
      this.#fail(
        this.#error ? wrapIoError(this.#error, this.#context) : new errors.ConnectionError("the server closed the connection"),
      );
    });
  }

  roundtrip(frame: Buffer, count: number, timeout: number | null, context: string): Promise<Reply[]> {
    if (this.dead) return Promise.reject(new errors.ConnectionError("the server closed the connection"));
    return new Promise((resolve, reject) => {
      const timer =
        timeout === null
          ? undefined
          : setTimeout(() => this.socket.destroy(new errors.TimeoutError(`${context}: timed out`)), timeout * 1000);
      const done = (): void => clearTimeout(timer);
      this.#chunks = [];
      this.#context = context;
      this.#pending = {
        count,
        resolve: (r) => (done(), resolve(r)),
        reject: (e) => (done(), reject(e)),
      };
      this.socket.write(frame);
    });
  }

  destroy(): void {
    this.dead = true;
    this.socket.destroy();
  }

  #onData(chunk: Buffer): void {
    if (!this.#pending) {
      this.destroy(); // the server never speaks first: data on an idle connection means it is unusable
      return;
    }
    this.#chunks.push(chunk);
    // The last reply ends with a newline, the separator between two replies with "\r\n":
    // a chunk that stops between two of them must not decode all those before it again
    if (chunk.at(-1) !== 0x0a || chunk.at(-2) === 0x0d) return;
    try {
      const replies = parseReplies(Buffer.concat(this.#chunks), this.#pending.count);
      if (replies) {
        const pending = this.#pending;
        this.#pending = null;
        this.#chunks = [];
        pending.resolve(replies);
      }
    } catch (err) {
      this.#fail(err as Error);
      this.destroy();
    }
  }

  #fail(err: Error): void {
    const pending = this.#pending;
    this.#pending = null;
    pending?.reject(err);
  }
}

// --- observer ------------------------------------------------------------------------------------

const EVENT_START = Buffer.from('{"event"');

export interface ObserveOptions {
  /** What to receive, one or several of `"set"`, `"del"` and `"expire"`; null for the writes and the deletions. */
  on?: EventType | readonly EventType[] | null;
  /** The `position` of an earlier observer, to also receive the changes made since. The last one it gave comes again. */
  resume?: Position | null;
  /** Give the stored text exactly, without JSON decoding. */
  raw?: boolean;
}

/**
 * The changes of some keys, on a connection of its own. Create it with `client.observe()`.
 *
 * Iterate it with `for await`: each turn waits for the next change and gives an `Event`. Leaving the
 * loop closes the connection, as do `close()` and `using`.
 *
 * A lost connection rejects with ConnectionError (TimeoutError if the server went silent) and ends
 * the observer. It never reconnects by itself: observe again with `resume: observer.position` to get
 * the changes made meanwhile or, if the server no longer has them, observe then read the keys again.
 * The server also closes the connection after a `restore`, when the user is deleted or changes password, and when the events are read too slowly.
 */
export class Observer implements AsyncIterableIterator<Event> {
  readonly #socket: net.Socket;
  readonly #events: AsyncGenerator<Event, undefined>;
  readonly #raw: boolean;
  #ahead: { event: Event; seq: number }[] = []; // received and not given yet, with the number to resume from once given
  #requests: ((reply: Reply) => void)[] = []; // of the observe() that wait for their reply, oldest first
  #reading: Promise<void> | null = null; // the read in progress, shared by next() and observe()
  #position: Position | null = null;
  #lines: Buffer[] = []; // received and not read yet, last first
  #partial: Buffer[] = []; // the start of the next line
  #wake: (() => void) | null = null;
  #closed = false;

  /** @internal Use `client.observe()`. */
  constructor(socket: net.Socket, raw: boolean) {
    this.#socket = socket;
    this.#raw = raw;
    this.#events = this.#iterate();
    // Paused mode: what is not read stays in the socket, so a slow loop does not fill the memory
    socket.removeAllListeners("data");
    socket.on("readable", () => this.#wake?.());
    socket.on("close", () => this.#wake?.());
  }

  /** @internal Send the command and wait for the server's agreement. */
  async _start(command: string, timeout: number | null, resume: Position | null): Promise<void> {
    try {
      this.#socket.write(buildFrame([command]));
      const reply = parseReplies(await this.#readLine(timeout), 1)?.[0];
      if (!reply) throw new errors.ProtocolError("incomplete reply to observe");
      if (reply.code !== 0) throw makeError(reply, command);
      const { historyId, nextSeq } = reply.response as { historyId?: string; nextSeq: number };
      if (historyId !== undefined) this.#position = resume ?? { historyId, seq: nextSeq }; // an older server gives none
    } catch (err) {
      this.close();
      throw err;
    }
  }

  /**
   * Where to `resume` from after a lost connection: the last change given by the iteration. It stays
   * readable once the observer is closed. null if the server is too old to resume.
   */
  get position(): Position | null {
    return this.#position;
  }

  /**
   * Also follow the keys matching `keys`, on the same connection (64 patterns at most). It may be
   * called while the loop waits for a change.
   *
   * A change that several patterns select is received once. The options and the errors are those of
   * `client.observe()`. A refusal by the server leaves the observer as it was. To resume an observer
   * of several patterns, give its `position` to each of them.
   *
   * @throws PayloadTooLargeError The observer already has 64 patterns.
   * @throws ConnectionError The observer is closed, or the server is too old and closed the connection.
   */
  async observe(match: Match, keys: string, options: Omit<ObserveOptions, "raw"> = {}): Promise<void> {
    const command = observeCommand(match, keys, options);
    if (this.#closed) throw new errors.ConnectionError("the observer is closed");
    let refused: Reply | null = null;
    let answered = false;
    this.#requests.push((reply) => {
      answered = true;
      if (reply.code !== 0) refused = reply;
      else if (options.resume && this.#position) {
        // The changes of the new pattern go back to `resume`: until they come, a cut must not lose them
        const first = options.resume.seq;
        this.#ahead = this.#ahead.map(({ event, seq }) => ({ event, seq: Math.min(seq, first) }));
        this.#position = { historyId: this.#position.historyId, seq: Math.min(this.#position.seq, first) };
      }
    });
    this.#socket.write(buildFrame([command]));
    try {
      while (!answered) await this.#read();
    } catch (err) {
      this.close();
      throw err;
    }
    if (refused) throw makeError(refused, command);
  }

  /** Wait for the next change. `done` is true once the observer is closed. */
  next(): Promise<IteratorResult<Event, undefined>> {
    return this.#events.next();
  }

  /** Close the observer; `for await` calls it when the loop is left early. */
  async return(): Promise<IteratorResult<Event, undefined>> {
    this.close();
    return { done: true, value: undefined };
  }

  /** Close the connection and end the iteration in progress. Calling it again does nothing. */
  close(): void {
    this.#closed = true;
    this.#socket.destroy();
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  [Symbol.dispose](): void {
    this.close();
  }

  async *#iterate(): AsyncGenerator<Event, undefined> {
    try {
      while (!this.#closed) {
        const next = this.#ahead.shift();
        if (!next) {
          await this.#read();
          continue;
        }
        if (this.#position) this.#position = { historyId: this.#position.historyId, seq: next.seq };
        yield next.event;
      }
    } catch (err) {
      if (!this.#closed) throw err;
    } finally {
      this.close();
    }
  }

  /** Receive one line: an event to give, the reply to an observe(), or a heartbeat. */
  #read(): Promise<void> {
    this.#reading ??= this.#receive().finally(() => (this.#reading = null));
    return this.#reading;
  }

  async #receive(): Promise<void> {
    const line = await this.#readLine(OBSERVE_TIMEOUT);
    if (!line.length) return; // a heartbeat
    if (this.#requests.length && !line.subarray(0, 8).equals(EVENT_START)) {
      const reply = parseReplies(line, 1)?.[0];
      if (!reply) throw new errors.ProtocolError("incomplete reply to observe");
      this.#requests.shift()!(reply);
      return;
    }
    const event = parseEvent(line, this.#raw);
    this.#ahead.push({ event, seq: event.seq });
  }

  async #readLine(timeout: number | null): Promise<Buffer> {
    while (!this.#lines.length) {
      const chunk: Buffer | null = this.#socket.read();
      if (chunk !== null) this.#split(chunk);
      else if (this.#socket.closed) {
        throw wrapIoError(this.#socket.errored ?? new Error("the server closed the connection"), "observe failed");
      } else await this.#wait(timeout);
    }
    return this.#lines.pop()!;
  }

  #split(chunk: Buffer): void {
    let start = 0;
    for (let end; (end = chunk.indexOf(0x0a, start)) !== -1; start = end + 1) {
      const rest = chunk.subarray(start, end);
      this.#lines.push(this.#partial.length ? Buffer.concat([...this.#partial, rest]) : rest);
      this.#partial = [];
    }
    this.#lines.reverse();
    if (start < chunk.length) this.#partial.push(chunk.subarray(start));
  }

  /** Wait until the socket has data or is closed. */
  #wait(timeout: number | null): Promise<void> {
    return new Promise((resolve) => {
      const expire = (): void => {
        if (this.#wake === wake) this.#socket.destroy(new errors.TimeoutError("observe failed: timed out"));
      };
      // After a long blocking task, the timer runs before the data already received: let it in first
      const timer = timeout === null ? undefined : setTimeout(() => setImmediate(expire), timeout * 1000);
      const wake = (): void => {
        clearTimeout(timer);
        this.#wake = null;
        resolve();
      };
      this.#wake = wake;
    });
  }
}

// --- client --------------------------------------------------------------------------------------

export interface ConnectOptions {
  /** The server's `DBPort`. */
  port?: number;
  /** 1 to 64 characters, without `.`, whitespace, quote or backslash. */
  username: string;
  /** Never sent as is: the client sends sha256(username + password). */
  password: string;
  /**
   * Encrypt the connection (server started with `useSSL: true`). Without it, the authentication
   * token travels in clear and an InsecureConnectionWarning is emitted.
   */
  tls?: boolean;
  /**
   * PEM file of the CA (or self-signed certificate) that checks the server, host name included.
   * With `tls` and no `cert`, the certificate is not checked and an InsecureConnectionWarning is
   * emitted. Ignored without `tls`.
   */
  cert?: string | null;
  /** Seconds to wait for each reply; null waits forever. */
  timeout?: number | null;
  /** Seconds for the TCP connection, the TLS handshake and authentication; null waits forever. */
  connectTimeout?: number | null;
  /**
   * Reconnect when the server closed an idle connection. A request is only sent again if it never
   * left; it is never replayed after being sent.
   */
  retryOnDisconnect?: boolean;
}

export interface PipelineOptions {
  /** If true, `execute()` throws the first error; otherwise errors are returned in the result list. */
  raiseOnError?: boolean;
}

/**
 * An authenticated connection to a ZestDB server. Create it with `connect()`.
 *
 * Each command resolves its result; a non-zero return code rejects with the matching ZestError
 * subclass. Commands share one TCP connection and run one after the other, in call order.
 * Use `await using` (or `close()`) to close the connection.
 */
export class Client extends Commands {
  readonly #host: string;
  readonly #port: number;
  readonly #username: string;
  readonly #token: string;
  readonly #tls: boolean;
  readonly #cert: string | null;
  readonly #timeout: number | null;
  readonly #connectTimeout: number | null;
  readonly #retry: boolean;
  readonly #admin: Admin;
  #conn: Connection | null = null;
  #address: [string, number] = ["", 0];
  #closed = false;
  #tail: Promise<unknown> = Promise.resolve();

  /** @internal Use `connect()`. */
  constructor(host: string, options: Required<ConnectOptions>) {
    super();
    this.#host = host;
    this.#port = options.port;
    this.#username = options.username;
    this.#token = token(options.username, options.password);
    this.#tls = options.tls;
    this.#cert = options.cert;
    this.#timeout = options.timeout;
    this.#connectTimeout = options.connectTimeout;
    this.#retry = options.retryOnDisconnect;
    this.#admin = new Admin(this, this);
  }

  // Public API

  /** The admin commands, run on this client's connection. */
  get admin(): Admin {
    return this.#admin;
  }

  /** The host name or address given to `connect()`. */
  get host(): string {
    return this.#host;
  }

  /** The server port. */
  get port(): number {
    return this.#port;
  }

  /** The authenticated user. */
  get username(): string {
    return this.#username;
  }

  /** True if the connection uses TLS. */
  get tls(): boolean {
    return this.#tls;
  }

  /** The IP address and port actually used after DNS resolution. */
  get address(): [string, number] {
    return [...this.#address];
  }

  /** True once `close()` was called. */
  get closed(): boolean {
    return this.#closed;
  }

  /** Return a new Pipeline that sends its commands in one frame through this client. */
  pipeline(options: PipelineOptions = {}): Pipeline {
    return new Pipeline(this, options);
  }

  /** Return a new Transaction, whose writes are applied together or not at all. */
  transaction(): Transaction {
    return new Transaction(this);
  }

  /**
   * Follow the changes of the keys matching `pattern`, as they happen.
   *
   * Opens a connection of its own, with this client's credentials: the client stays usable, and
   * closing it does not close the observer. Every change made after the promise resolves is received.
   *
   * @throws InvalidRegexError The server refused the regex, or does not know this `match`.
   * @throws HistoryLostError The server no longer has every change since `resume`: observe without
   * it, then read the keys again.
   * @throws InvalidModeError `on` is empty, or the server is too old for `"expire"`, several events or `resume`.
   * @throws UnknownCommandError The server is too old for `observe`.
   */
  async observe(match: Match, keys: string, options: ObserveOptions = {}): Promise<Observer> {
    const command = observeCommand(match, keys, options);
    if (this.#closed) throw new errors.ConnectionError("the client is closed");
    const [conn] = await this.#dial();
    const observer = new Observer(conn.socket, options.raw ?? false);
    await observer._start(command, this.#timeout, options.resume ?? null);
    return observer;
  }

  /**
   * Send a raw command, written as the server reads it, and return its reply. A non-zero return
   * code does not reject; a lost connection still rejects with ConnectionError. Use it for commands
   * this client does not cover yet, but never for `observe`: the connection would turn into a stream
   * of events. Use `observe()`.
   */
  async executeCommand(command: string): Promise<Reply> {
    return (await this._execute([command]))[0]!;
  }

  /** Close the connection once the commands already sent are answered. Calling it again does nothing; the client cannot be reused. */
  async close(): Promise<void> {
    await this.#exclusive(async () => {
      this.#closed = true;
      this.#drop();
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  override toString(): string {
    const state = this.#closed ? "closed" : `${this.#address[0]}:${this.#address[1]}`;
    return `<zestdb.Client ${this.#username}@${this.#host}:${this.#port} (${state})>`;
  }

  // Internals

  /** @internal */
  async _run<T>(build: () => string, convert: Convert<T>, accept: readonly number[] = []): Promise<T> {
    const command = build();
    const [reply] = await this._execute([command]);
    return finish(reply!, command, convert, accept);
  }

  /** @internal Send commands in one frame and return their replies. */
  async _execute(commands: string[]): Promise<Reply[]> {
    const frame = buildFrame(commands);
    if (frame.length - 4 > MAX_REQUEST_SIZE) {
      throw new errors.PayloadTooLargeError("the request exceeds 64 MiB and was not sent", { code: 111 });
    }
    return this.#exclusive(async () => {
      const conn = await this.#ensureConnected();
      try {
        return await conn.roundtrip(frame, commands.length, this.#timeout, "request failed");
      } catch (err) {
        this.#drop(); // the connection state is unknown after a failed exchange: never reuse it
        throw err;
      }
    });
  }

  /** @internal Open the client's connection. */
  async _open(): Promise<void> {
    [this.#conn, this.#address] = await this.#dial();
  }

  /** Open a connection, run the TLS handshake if asked, and authenticate; return it with the address it reached. */
  async #dial(): Promise<[Connection, [string, number]]> {
    let stage = `cannot connect to ${this.#host}:${this.#port}`;
    let tlsStage = false;
    let socket: net.Socket = net.connect({ host: this.#host, port: this.#port, noDelay: true });
    socket.on("error", noop); // errors are handled through once() and Connection
    const timer =
      this.#connectTimeout === null
        ? undefined
        : setTimeout(() => socket.destroy(new errors.TimeoutError(`${stage}: timed out`)), this.#connectTimeout * 1000);
    try {
      await once(socket, "connect");
      const address: [string, number] = [socket.remoteAddress ?? "", socket.remotePort ?? 0];
      if (this.#tls) {
        stage = "TLS handshake failed";
        tlsStage = true;
        socket = tls.connect({
          socket,
          host: this.#host, // checked against the certificate; without it Node checks "localhost"
          servername: net.isIP(this.#host) ? undefined : this.#host,
          ca: this.#cert === null ? undefined : readFileSync(this.#cert),
          rejectUnauthorized: this.#cert !== null,
        });
        socket.on("error", noop);
        await once(socket, "secureConnect");
        tlsStage = false;
      }
      stage = "authentication failed";
      const conn = new Connection(socket);
      const auth = buildFrame([`Authorization: ${this.#username}.${this.#token}`]);
      const [reply] = await conn.roundtrip(auth, 1, null, stage);
      if (reply!.code !== 0) {
        conn.destroy();
        throw makeError(reply!, null);
      }
      return [conn, address];
    } catch (err) {
      socket.destroy();
      throw wrapIoError(err, stage, tlsStage);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Run `fn` once every earlier call has settled: one exchange at a time on the socket. */
  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(fn, fn);
    this.#tail = run.catch(noop);
    return run;
  }

  async #ensureConnected(): Promise<Connection> {
    if (this.#closed) throw new errors.ConnectionError("the client is closed");
    if (this.#conn?.dead) this.#drop();
    if (!this.#conn) {
      if (!this.#retry) throw new errors.ConnectionError("the connection was lost and retryOnDisconnect is false");
      await this._open();
    }
    return this.#conn!;
  }

  #drop(): void {
    this.#conn?.destroy();
    this.#conn = null;
  }
}

// --- pipeline ------------------------------------------------------------------------------------

/**
 * Commands queued and sent in one frame: one round trip and one WAL write on the server.
 *
 * Create it with `client.pipeline()`. Every command method of Client (and of `pipeline.admin`)
 * checks its arguments, queues the command and returns the pipeline, so calls chain. `execute()`
 * sends the queue. It is not a transaction: each command succeeds or fails alone. Disposed with
 * `using`, a queue left unexecuted is discarded.
 */
export class Pipeline extends Commands<Pipeline> {
  /** The admin commands, queued in this pipeline. */
  readonly admin: PipelineAdmin;
  /** If true, `execute()` throws the first error; otherwise errors are returned in the result list. */
  raiseOnError: boolean;
  readonly #client: Client;
  #queue: [string, Convert<unknown>, readonly number[]][] = [];

  constructor(client: Client, { raiseOnError = true }: PipelineOptions = {}) {
    super();
    this.#client = client;
    this.raiseOnError = raiseOnError;
    this.admin = new PipelineAdmin(this, client);
  }

  /** @internal */
  _run<T>(build: () => string, convert: Convert<T>, accept: readonly number[] = []): Pipeline {
    this.#queue.push([build(), convert, accept]);
    return this;
  }

  /** @internal Empty the queue and return it. */
  _take(): [string, Convert<unknown>, readonly number[]][] {
    const queue = this.#queue;
    this.#queue = [];
    return queue;
  }

  /**
   * Send the queue in one frame and return one result per command, in order, each converted as the
   * matching Client method converts it. The queue is emptied, even when an error is thrown.
   *
   * @throws ZestError With `raiseOnError`, the first failed command's error; its `results` holds
   *   every result, failed commands as errors.
   * @throws PayloadTooLargeError The frame would exceed 64 MiB; nothing is sent. It is also the error of
   *   the commands that follow 64 MiB of replies: the server does not run them.
   * @throws ConnectionError The connection failed; the commands are not replayed.
   */
  async execute(): Promise<unknown[]> {
    const queue = this._take();
    if (!queue.length) return [];
    const replies = await this.#client._execute(queue.map(([command]) => command));
    const results: unknown[] = [];
    let first: errors.ZestError | null = null;
    queue.forEach(([command, convert, accept], i) => {
      try {
        results.push(finish(replies[i]!, command, convert, accept));
      } catch (err) {
        if (!(err instanceof errors.ZestError)) throw err;
        results.push(err);
        first ??= err;
      }
    });
    if (first !== null && this.raiseOnError) {
      (first as errors.ZestError).results = results;
      throw first;
    }
    return results;
  }

  /** Empty the queue without sending anything. */
  reset(): void {
    this.#queue = [];
  }

  /** The number of queued commands. */
  get length(): number {
    return this.#queue.length;
  }

  [Symbol.dispose](): void {
    this.reset(); // a queue left unexecuted is discarded, never sent
  }
}

// --- transaction ---------------------------------------------------------------------------------

/**
 * Writes applied together, or not at all. Create it with `client.transaction()`.
 *
 * Each method checks its arguments, queues the command and returns the transaction, so calls chain.
 * Nothing is sent, and nothing is locked on the server, before `execute()`. Disposed with `using`, a
 * queue left unexecuted is discarded.
 */
export class Transaction {
  readonly #client: Client;
  readonly #commands: Pipeline;

  constructor(client: Client) {
    this.#client = client;
    this.#commands = new Pipeline(client);
  }

  /**
   * Apply the transaction only if the stored text of `key` equals `expected`, byte for byte, or, with
   * `null`, if the key does not exist.
   */
  check(key: string, expected: string | Uint8Array | null): this {
    this.#commands.check(key, expected);
    return this;
  }

  /** Queue a `set()`. */
  set(key: string, value: Value, options: SetOptions = {}): this {
    this.#commands.set(key, value, options);
    return this;
  }

  /** Queue a `getset()`. */
  getset(key: string, newValue: Value, options: GetOptions = {}): this {
    this.#commands.getset(key, newValue, options);
    return this;
  }

  /** Queue a `delete()`. A missing key does not stop the transaction. */
  delete(key: string): this {
    this.#commands.delete(key);
    return this;
  }

  /** Queue a `getdel()`. A missing key does not stop the transaction. */
  getdel(key: string, options: GetOptions = {}): this {
    this.#commands.getdel(key, options);
    return this;
  }

  /** Queue a `setnx()`. An existing key stops the transaction. */
  setnx(key: string, value: Value, options: Pick<SetOptions, "ttl"> = {}): this {
    this.#commands.setnx(key, value, options);
    return this;
  }

  /** Queue a `cas()`. Another value stops the transaction. */
  cas(key: string, expected: string | Uint8Array, newValue: Value): this {
    this.#commands.cas(key, expected, newValue);
    return this;
  }

  /** Queue a `deleteIf()`. A missing key or another value stops the transaction. */
  deleteIf(key: string, expected: string | Uint8Array): this {
    this.#commands.deleteIf(key, expected);
    return this;
  }

  /** Queue an `incr()`. */
  incr(key: string, amount: number | bigint = 1): this {
    this.#commands.incr(key, amount);
    return this;
  }

  /** Queue a `decr()`. */
  decr(key: string, amount: number | bigint = 1): this {
    this.#commands.decr(key, amount);
    return this;
  }

  /** Queue a `jset()`. A missing key or parent stops the transaction. */
  jset(key: string, pointer: string, newValue: Value): this {
    this.#commands.jset(key, pointer, newValue);
    return this;
  }

  /** Queue a `jdel()`. A missing key or part stops the transaction. */
  jdel(key: string, pointer: string): this {
    this.#commands.jdel(key, pointer);
    return this;
  }

  /** Queue a `jincr()`. A missing key or parent stops the transaction. */
  jincr(key: string, pointer: string, amount: number | bigint = 1): this {
    this.#commands.jincr(key, pointer, amount);
    return this;
  }

  /** Queue a `getex()`. A missing key does not stop the transaction. */
  getex(key: string, duration: Duration, options: GetOptions = {}): this {
    this.#commands.getex(key, duration, options);
    return this;
  }

  /** Queue an `expire()`. A missing key does not stop the transaction. */
  expire(key: string, duration: Duration): this {
    this.#commands.expire(key, duration);
    return this;
  }

  /** Queue an `expireat()`. A missing key does not stop the transaction. */
  expireat(key: string, when: Timestamp): this {
    this.#commands.expireat(key, when);
    return this;
  }

  /** Queue a `persist()`. A missing key does not stop the transaction. */
  persist(key: string): this {
    this.#commands.persist(key);
    return this;
  }

  /**
   * Send the transaction and return one result per command, in order, once it is applied. Each one is
   * converted as the matching Client method converts it. The queue is emptied, even when an error is
   * thrown. If an `after` trigger of the server fails, its error is in the list: the transaction stays
   * applied.
   *
   * @throws TransactionConflictError A `check`, `setnx`, `cas` or `deleteIf` failed, and nothing was applied: read the values again and retry.
   * @throws WalWriteFailedError The transaction was applied but may be lost if the server crashes.
   * @throws ZestError The server refused a command, the error's `command`, and nothing was applied.
   * @throws ConnectionError The connection failed: the transaction was applied entirely, or not at all.
   */
  async execute(): Promise<unknown[]> {
    const queue = this.#commands._take();
    if (!queue.length) return [];
    const commands = queue.map(([command]) => command);
    const reply = (await this.#client._execute([["multi", ...commands].join("\n")]))[0]!;
    if (!Array.isArray(reply.response)) {
      const where = dict(reply) as { index?: number; message?: string };
      const error = makeError(reply, where.index === undefined ? "multi" : commands[where.index]!);
      error.message = where.message ?? "";
      throw error;
    }
    const replies = parseResults(reply.rawResponse, queue.length);
    const results = queue.map(([command, convert, accept], i) => {
      try {
        return finish(replies[i]!, command, convert, accept);
      } catch (err) {
        if (!(err instanceof errors.ZestError)) throw err;
        return err;
      }
    });
    if (reply.code !== 0) {
      const error = makeError(reply, "multi");
      error.results = results;
      throw error;
    }
    return results;
  }

  /** Empty the queue without sending anything. */
  reset(): void {
    this.#commands.reset();
  }

  /** The number of queued commands. */
  get length(): number {
    return this.#commands.length;
  }

  [Symbol.dispose](): void {
    this.reset(); // a queue left unexecuted is discarded, never sent
  }
}

// --- module functions ----------------------------------------------------------------------------

/**
 * Open a connection, run the TLS handshake if asked, authenticate, and return the Client.
 *
 * @param host Host name, IPv4 or IPv6 address. Every address it resolves to is tried.
 * @throws ConnectionError The host cannot be resolved or reached, or the connection closed.
 * @throws TimeoutError The server did not answer in time.
 * @throws TLSError The TLS handshake failed or the certificate was refused.
 * @throws AuthenticationError Wrong credentials, or the user is locked out from this address for 60 s.
 * @throws RangeError Invalid username or port.
 */
export async function connect(host = "localhost", options: ConnectOptions): Promise<Client> {
  const {
    port = DEFAULT_PORT,
    username: user,
    password,
    tls: useTls = false,
    cert = null,
    timeout = DEFAULT_TIMEOUT,
    connectTimeout = DEFAULT_TIMEOUT,
    retryOnDisconnect = true,
  } = options;
  username(user);
  if (typeof password !== "string") throw new TypeError("password must be a string");
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) throw new RangeError(`invalid port: ${port}`);
  if (!useTls) {
    process.emitWarning(
      new errors.InsecureConnectionWarning(
        "connection without TLS: the authentication token travels in clear and can be replayed",
      ),
    );
  } else if (cert === null) {
    process.emitWarning(new errors.InsecureConnectionWarning("TLS without cert: the server certificate is not checked"));
  }
  const client = new Client(host, {
    port,
    username: user,
    password,
    tls: useTls,
    cert,
    timeout,
    connectTimeout,
    retryOnDisconnect,
  });
  await client._open();
  return client;
}

/** Writes the replica still has to apply: the primary's nextSeq minus the replica's. */
export async function replicationLag(primary: Client, replica: Client): Promise<number> {
  const [p, r] = await Promise.all([primary.info(), replica.info()]);
  if (p.replication === null || r.replication === null) {
    throw new RangeError("both servers must have replication enabled");
  }
  return p.replication.nextSeq - r.replication.nextSeq;
}
