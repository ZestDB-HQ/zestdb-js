/** Errors thrown by the client, one per server return code. */

/** The connection or a password travels without TLS, or the server certificate is not checked. Emitted with `process.emitWarning()`. */
export class InsecureConnectionWarning extends Error {
  override name = "InsecureConnectionWarning";
}

export interface ZestErrorOptions {
  code?: number | null;
  response?: unknown;
  affectedRows?: number;
  command?: string | null;
}

/**
 * Base class of every error thrown by zestdb.
 *
 * `message` holds the Lua error message for codes 600, 603 and 604 and is empty otherwise;
 * `toString()` and the stack trace show the code, the message and the command.
 */
export class ZestError extends Error {
  /** The server return code, or null for an error raised by the client itself. */
  code: number | null;
  /** The `response` field of the server reply. */
  response: unknown;
  /** The `affectedRows` field of the server reply. */
  affectedRows: number;
  /** The command that failed, or null. */
  command: string | null;
  /** Set by `Pipeline.execute()`: one result or error per queued command. */
  results: unknown[] | null = null;

  constructor(message = "", { code = null, response = null, affectedRows = 0, command = null }: ZestErrorOptions = {}) {
    super(describe(message, code, command));
    this.name = new.target.name;
    void this.stack; // V8 formats the stack header lazily: freeze it with the full description
    this.message = message;
    this.code = code;
    this.response = response;
    this.affectedRows = affectedRows;
    this.command = command;
  }

  /** True if retrying the same command later may succeed (rate limit or lost connection). */
  get retryable(): boolean {
    return this instanceof RateLimitedError || this instanceof ConnectionError;
  }

  override toString(): string {
    return `${this.name}: ${describe(this.message, this.code, this.command) || this.name}`;
  }
}

function describe(message: string, code: number | null, command: string | null): string {
  const parts = code === null ? [] : [`code ${code}`];
  if (message) parts.push(message);
  if (command) parts.push(`command: ${command.length <= 80 ? command : command.slice(0, 77) + "..."}`);
  return parts.join(", ");
}

/** The connection could not be opened, or was lost. */
export class ConnectionError extends ZestError {}
/** The TLS handshake failed or the server certificate was refused. */
export class TLSError extends ConnectionError {}
/** The server did not answer in time. */
export class TimeoutError extends ConnectionError {}
/** The server sent a reply the client cannot read. */
export class ProtocolError extends ZestError {}

// Families, by hundreds of the return code
/** 1xx: malformed command or request. */
export class RequestError extends ZestError {}
/** 2xx: key or value. */
export class DataError extends ZestError {}
/** 3xx: authentication and permissions. */
export class AccessError extends ZestError {}
/** 4xx: configuration. */
export class ConfigError extends ZestError {}
/** 5xx: server-side failure. */
export class ServerError extends ZestError {}
/** 6xx: scripts. */
export class ScriptingError extends ZestError {}
/** 100: the command is empty or only whitespace. */
export class NoCommandError extends RequestError {}
/** 101: the command, or its sub-command, does not exist. */
export class UnknownCommandError extends RequestError {}
/** 102: the command needs a key. */
export class MissingKeyError extends RequestError {}
/** 103: the command needs a value, or `script load` needs the code. */
export class MissingValueError extends RequestError {}
/** 104: a mode was given without a pattern. */
export class MissingPatternError extends RequestError {}
/** 105: not enough arguments. */
export class MissingArgumentsError extends RequestError {}
/**
 * 106: `delby` with an invalid mode, or a regex that is invalid, too complex or uses back-references.
 * Also `observe` when what it should report is not `set` or `del`.
 */
export class InvalidModeError extends RequestError {}
/** 107: invalid mode, or a regex that is invalid, too complex, too slow or uses back-references. */
export class InvalidRegexError extends RequestError {}
/** 108: `lim` is not followed by a whole number, or an option of `keys`, `getby`, `take` or `jfind` is unknown. */
export class InvalidLimitError extends RequestError {}
/** 109: the TTL is not a positive integer. */
export class InvalidTtlError extends RequestError {}
/** 110: a command length in the request frame does not match its content. */
export class MalformedBatchError extends RequestError {}
/**
 * 111: the request exceeds 64 MiB (1 MiB before authentication), or its reply would.
 *
 * The client throws it before sending a request that is too large; the server would close the connection.
 * For a reply, read `keys()`, `getBy()` and `jfind()` page by page. In a pipeline, the commands that follow 64 MiB
 * of replies are not run, and get it too.
 */
export class PayloadTooLargeError extends RequestError {}
/** 112: the `incr` / `decr` / `jincr` increment is not an integer. */
export class InvalidIncrementError extends RequestError {}
/** 113: a value is not between double quotes, something follows it, or the command has too many words. */
export class InvalidValueFormatError extends RequestError {}
/** 114: `jget`, `jset`, `jdel` or `jincr` with an invalid JSON Pointer, or `jdel` on the whole document. */
export class InvalidPointerError extends RequestError {}
/** 200: the key does not exist, was deleted or has expired. */
export class KeyNotFoundError extends DataError {}
/** 201: the key is longer than `MaxKeySize`. */
export class InvalidKeyError extends DataError {}
/** 202: the value is longer than `MaxValueSize`. */
export class ValueTooLargeError extends DataError {}
/** 203: `user add` or `user passwd` with an empty password. A server that does not have `take` also refuses an empty value. */
export class EmptyValueError extends DataError {}
/** 204: `jsonOnly` is enabled, or the command is `jset` or `jfind`, and the value is not valid JSON. */
export class JsonOnlyError extends DataError {}
/** 205: `incr` / `decr` / `jincr` on a value, or a field, that is not a 64-bit integer; it is left unchanged. */
export class NotAnIntegerError extends DataError {}
/** 206: `incr` / `decr` / `jincr` would leave the 64-bit integer range; the value is left unchanged. */
export class IntegerOverflowError extends DataError {}
/** 207: `setnx` or `check` on an existing key. `setnx()` and `check()` resolve false instead; seen via `executeCommand()`. */
export class KeyExistsError extends DataError {}
/** 208: `cas`, `delif` or `check` found another value. `cas()`, `deleteIf()` and `check()` resolve false instead; seen via `executeCommand()`. */
export class ValueMismatchError extends DataError {}
/** 209: `restore`: no such archive in `ArchiveStoragePath`. */
export class ArchiveNotFoundError extends DataError {}
/** 210: `restore`: the archive is unreadable or unsafe; the database is left unchanged. */
export class InvalidArchiveError extends DataError {}
/** 211: a `check`, `setnx`, `cas` or `deleteIf` of a transaction failed, and nothing was applied. Read the values again and retry. */
export class TransactionConflictError extends DataError {
  /** The position of the command that failed in the transaction, from 0. */
  get index(): number {
    return (this.response as { index: number }).index;
  }
}
/** 212: `jget`, `jset`, `jdel` or `jincr` on a value that is not JSON. */
export class NotJsonError extends DataError {}
/** 213: the pointer leads nowhere. `jget()` resolves its default instead, `jset()` and `jdel()` false; `jincr()` rejects with it. */
export class PathNotFoundError extends DataError {}
/** 214: `observe()` cannot resume, the server no longer has every change since that position: observe without `resume`, then read the keys again. */
export class HistoryLostError extends DataError {}
/** 215: `jfind` with a prefix and a pointer that the server's `JsonIndexes` does not have. */
export class IndexNotFoundError extends DataError {}
/** 300: wrong user or password, or the user is locked out for 60 s after 5 failures from this address. */
export class AuthenticationError extends AccessError {}
/** 301: the user's role does not allow this command, or the key is outside the user's `keyPrefix`. */
export class PermissionDeniedError extends AccessError {}
/** 302: the user was deleted or its password changed; the connection is closed. */
export class SessionRevokedError extends AccessError {}
/** 303: `readOnly` is enabled and the command writes. */
export class ReadOnlyError extends AccessError {}
/** 304: the user's rate or bandwidth limit is exceeded; the command was not run. Retry later. */
export class RateLimitedError extends AccessError {}
/** 305: `user add`: a user of that name already exists. */
export class UserExistsError extends AccessError {}
/** 306: no user of that name. */
export class UserNotFoundError extends AccessError {}
/** 307: the user name is empty, too long, or holds a `.`, whitespace, a quote, a backslash or a non-ASCII character. */
export class InvalidUserNameError extends AccessError {}
/** 308: the role is not `read`, `write`, `admin` or `replica`, or one of the last two for a user with a key prefix. */
export class InvalidRoleError extends AccessError {}
/** 309: the change would leave no admin. */
export class LastAdminError extends AccessError {}
/** 310: `replicate`: the replica's address is not in `allowedReplicas`. */
export class ReplicaNotAllowedError extends AccessError {}
/** 311: `replicate`: this instance is itself a replica. */
export class NotPrimaryError extends AccessError {}
/** 312: a write, `call` or `restore` sent to a replica. */
export class ReplicaReadOnlyError extends AccessError {}
/** 313: `clients kill`: no open connection has this id. `clientsKill()` resolves false instead. */
export class ClientNotFoundError extends AccessError {}
/** 400: unknown `scfg` parameter. */
export class UnknownConfigParamError extends ConfigError {}
/** 401: the `scfg` value is invalid or out of range. */
export class InvalidConfigValueError extends ConfigError {}
/** 402: the setting cannot change at runtime: edit `config.yaml` and restart. */
export class ConfigNotReloadableError extends ConfigError {}
/** 403: `config.yaml` could not be read; the current configuration is kept. */
export class ReloadFailedError extends ConfigError {}
/** 500: the command raised an unexpected exception on the server. */
export class InternalError extends ServerError {}
/** 501: the value could not be read, failed its checksum, or could not be decompressed. */
export class ReadFailedError extends ServerError {}
/** 502: the value, a script file or `config.yaml` could not be written. */
export class WriteFailedError extends ServerError {}
/** 503: the write was applied but could not be logged in the WAL. */
export class WalWriteFailedError extends ServerError {}
/** 504: `save` could not create the archive, or an archive or restore is in progress. */
export class ArchiveFailedError extends ServerError {}
/** 505: `restore` failed; the database keeps its previous data. */
export class RestoreFailedError extends ServerError {}
/** 600: a script failed to load or raised an error; `message` holds the Lua error. */
export class ScriptError extends ScriptingError {}
/** 601: no script of that name. */
export class ScriptNotFoundError extends ScriptingError {}
/** 602: `call`: no registered function of that name. */
export class FunctionNotFoundError extends ScriptingError {}
/** 603: a `before` trigger rejected the write; `message` holds the Lua error. */
export class TriggerRejectedError extends ScriptingError {}
/** 604: a script exceeded its instruction, memory or nesting limit; see `message`. */
export class ScriptLimitExceededError extends ScriptingError {}

const BY_CODE: Record<number, typeof ZestError> = {
  100: NoCommandError,
  101: UnknownCommandError,
  102: MissingKeyError,
  103: MissingValueError,
  104: MissingPatternError,
  105: MissingArgumentsError,
  106: InvalidModeError,
  107: InvalidRegexError,
  108: InvalidLimitError,
  109: InvalidTtlError,
  110: MalformedBatchError,
  111: PayloadTooLargeError,
  112: InvalidIncrementError,
  113: InvalidValueFormatError,
  114: InvalidPointerError,
  200: KeyNotFoundError,
  201: InvalidKeyError,
  202: ValueTooLargeError,
  203: EmptyValueError,
  204: JsonOnlyError,
  205: NotAnIntegerError,
  206: IntegerOverflowError,
  207: KeyExistsError,
  208: ValueMismatchError,
  209: ArchiveNotFoundError,
  210: InvalidArchiveError,
  211: TransactionConflictError,
  212: NotJsonError,
  213: PathNotFoundError,
  214: HistoryLostError,
  215: IndexNotFoundError,
  300: AuthenticationError,
  301: PermissionDeniedError,
  302: SessionRevokedError,
  303: ReadOnlyError,
  304: RateLimitedError,
  305: UserExistsError,
  306: UserNotFoundError,
  307: InvalidUserNameError,
  308: InvalidRoleError,
  309: LastAdminError,
  310: ReplicaNotAllowedError,
  311: NotPrimaryError,
  312: ReplicaReadOnlyError,
  313: ClientNotFoundError,
  400: UnknownConfigParamError,
  401: InvalidConfigValueError,
  402: ConfigNotReloadableError,
  403: ReloadFailedError,
  500: InternalError,
  501: ReadFailedError,
  502: WriteFailedError,
  503: WalWriteFailedError,
  504: ArchiveFailedError,
  505: RestoreFailedError,
  600: ScriptError,
  601: ScriptNotFoundError,
  602: FunctionNotFoundError,
  603: TriggerRejectedError,
  604: ScriptLimitExceededError,
};

const BY_FAMILY: Record<number, typeof ZestError> = {
  1: RequestError,
  2: DataError,
  3: AccessError,
  4: ConfigError,
  5: ServerError,
  6: ScriptingError,
};

/** Return the error class for a return code; an unknown code maps to its family, else ZestError. */
export function errorForCode(code: number): typeof ZestError {
  return BY_CODE[code] ?? BY_FAMILY[Math.floor(code / 100)] ?? ZestError;
}
