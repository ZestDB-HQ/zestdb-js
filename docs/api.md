# API reference

Everything below is exported by the `zestdb-js` package. The signatures are TypeScript; the package ships its type declarations. See the [guide](guide.md) for a walkthrough.

```js
import * as zestdb from "zestdb-js";
import { connect, Match, Role } from "zestdb-js";
```

- [Connecting](#connecting)
- [Client](#client)
- [Admin](#admin)
- [Pipeline](#pipeline)
- [Transaction](#transaction)
- [Observer](#observer)
- [Module functions](#module-functions)
- [Enums](#enums)
- [Result objects](#result-objects)
- [Errors](#errors)
- [Constants and types](#constants-and-types)

Every `Client` and `Admin` command returns a `Promise`. An invalid argument rejects with a `TypeError` (wrong type) or a `RangeError` (wrong value) before anything is sent.

## Connecting

### `connect()`

```ts
connect(host: string = "localhost", options: ConnectOptions): Promise<Client>

interface ConnectOptions {
  port?: number;                    // 7321
  username: string;
  password: string;
  tls?: boolean;                    // false
  cert?: string | null;             // null
  timeout?: number | null;          // 5
  connectTimeout?: number | null;   // 5
  retryOnDisconnect?: boolean;      // true
}
```

Open a connection, run the TLS handshake if asked, authenticate, and resolve the Client.

**Arguments**

- `host`: Host name, IPv4 or IPv6 address. Every address it resolves to is tried.
- `port`: The server's `DBPort`.
- `username`: 1 to 64 characters, without `.`, whitespace, quote or backslash.
- `password`: Never sent as is: the client sends sha256(username + password).
- `tls`: Encrypt the connection (server started with `useSSL: true`). Without it, the authentication token travels in clear and an InsecureConnectionWarning is emitted.
- `cert`: Path of the PEM file of the CA (or self-signed certificate) that checks the server, host name included. With `tls` and no `cert`, the certificate is not checked and an InsecureConnectionWarning is emitted. Ignored without `tls`.
- `timeout`: Seconds to wait for each reply; `null` waits forever.
- `connectTimeout`: Seconds for the TCP connection, the TLS handshake and authentication; `null` waits forever.
- `retryOnDisconnect`: Reconnect when the server closed an idle connection. A request is only sent again if it never left; it is never replayed after being sent.

**Rejects with**

- `ConnectionError`: The host cannot be resolved or reached, or the connection closed.
- `TimeoutError`: The server did not answer in time.
- `TLSError`: The TLS handshake failed or the certificate was refused.
- `AuthenticationError`: Wrong credentials, or the user is locked out from this address for 60 s.
- `RangeError`: Invalid username or port.

## Client

An authenticated connection to a ZestDB server. Create it with `connect()`.

Each command resolves its result; a non-zero return code rejects with the matching ZestError subclass. Commands share one TCP connection and run one after the other, in call order. Use `await using` (or `close()`) to close the connection.

### Properties and connection methods

#### `client.admin`

*Getter* → `Admin`

The admin commands, run on this client's connection.

#### `client.host`

*Getter* → `string`

The host name or address given to `connect()`.

#### `client.port`

*Getter* → `number`

The server port.

#### `client.username`

*Getter* → `string`

The authenticated user.

#### `client.tls`

*Getter* → `boolean`

True if the connection uses TLS.

#### `client.address`

*Getter* → `[string, number]`

The IP address and port actually used after DNS resolution.

#### `client.closed`

*Getter* → `boolean`

True once `close()` was called.

#### `client.pipeline()`

```ts
client.pipeline(options?: { raiseOnError?: boolean }): Pipeline
```

Return a new Pipeline that sends its commands in one frame through this client.

**Arguments**

- `raiseOnError`: If true (the default), `execute()` rejects with the first error; otherwise errors are returned in the result list.

#### `client.transaction()`

```ts
client.transaction(): Transaction
```

Return a new [Transaction](#transaction), whose writes are applied together or not at all.

#### `client.observe()`

```ts
client.observe(match: Match, keys: string, options?: { on?: EventType | readonly EventType[] | null; resume?: Position | null; raw?: boolean }): Promise<Observer>
```

Follow the changes of the matching keys, as they happen.

Opens a connection of its own, with this client's credentials: the client stays usable, and closing it does not close the observer. Every change made after the promise resolves is received.

**Arguments**

- `match`: How `keys` selects keys.
- `keys`: The pattern, without whitespace.
- `on`: What to receive, one or several of `"set"`, `"del"` and `"expire"`; `null` (the default) for the writes and the deletions.
- `resume`: The [`position`](#observerposition) of an earlier observer, to also receive the changes made since. The last one it gave comes again.
- `raw`: Give the stored text exactly, without JSON decoding.

**Rejects with**

- `InvalidRegexError`: The server refused the regex, or does not know this `match`.
- `HistoryLostError`: The server no longer has every change since `resume`: observe without it, then read the keys again.
- `InvalidModeError`: `on` is empty, or the server is too old for `"expire"`, several events or `resume`.
- `UnknownCommandError`: The server is too old for `observe`.

#### `client.executeCommand()`

```ts
client.executeCommand(command: string): Promise<Reply>
```

Send a raw command, written as the server reads it, and resolve its reply.

A non-zero return code does not reject; a lost connection still rejects with ConnectionError. Use it for commands this client does not cover yet, but never for `observe`: the connection would turn into a stream of events. Use `observe()`.

#### `client.close()`

```ts
client.close(): Promise<void>
```

Close the connection once the commands already sent are answered. Calling it again does nothing; the client cannot be reused. `client[Symbol.asyncDispose]()` does the same, for `await using`.

#### `client.toString()`

```ts
client.toString(): string
```

A description such as `<zestdb.Client bob@localhost:7321 (127.0.0.1:7321)>`.

### Commands

#### `client.get()`

```ts
client.get(key: string, options?: { default?: Value; raw?: boolean }): Promise<Value>
```

Resolve the value of `key`.

Stored text that is valid JSON comes back decoded (`"42"` gives 42, an object gives an object); any other text comes back as a string, and a value that is not UTF-8 as a `Buffer`.

**Arguments**

- `key`: The key.
- `default`: Returned when the key does not exist or has expired; `null` by default. A stored `null` also gives `null`.
- `raw`: Return the stored text exactly, without JSON decoding.

#### `client.exists()`

```ts
client.exists(key: string): Promise<boolean>
```

Resolve true if `key` exists and has not expired.

#### `client.check()`

```ts
client.check(key: string, expected: string | Uint8Array | null): Promise<boolean>
```

Resolve true if the value of `key` equals `expected`. Changes nothing.

**Arguments**

- `key`: The key.
- `expected`: The stored text, compared byte for byte, or `null` to check that the key does not exist.

**Rejects with**

- `TypeError`: `expected` is not a string, a `Uint8Array` or `null`.

#### `client.ttl()`

```ts
client.ttl(key: string): Promise<number>
```

Resolve the seconds left before `key` expires, rounded up.

Resolves `TTL_PERSISTENT` (-1) for a key without a TTL and `TTL_MISSING` (-2) for a missing key.

#### `client.count()`

```ts
client.count(match?: Match | string | null, pattern?: string | null): Promise<number>
```

Resolve the number of live keys, or of the keys matching `pattern`. Values are not read.

**Arguments**

- `match`: How `pattern` selects keys. Give both `match` and `pattern`, or neither.
- `pattern`: The pattern, without whitespace.

#### `client.keys()`

```ts
client.keys(match?: Match | string | null, pattern?: string | null, options?: { limit?: number | null; after?: string | null; between?: readonly [string, string] | null; reverse?: boolean }): Promise<string[]>
```

Resolve the live keys, sorted, or the keys matching `pattern`. Values are not read.

**Arguments**

- `match`: How `pattern` selects keys. Give both `match` and `pattern`, or neither (`null`).
- `pattern`: The pattern, without whitespace.
- `limit`: Return only the `limit` smallest keys.
- `after`: Return only the keys that sort after this one, or before it with `reverse`: the last key of the previous page.
- `between`: Return only the keys from the first one to the second one, both included.
- `reverse`: Return the last keys first; with `limit`, the `limit` largest ones.

**Rejects with**

- `PayloadTooLargeError`: The reply would exceed 64 MiB: read it [page by page](guide.md#reading-page-by-page), with `limit` and `after`.

#### `client.getBy()`

```ts
client.getBy(match?: Match | string | null, pattern?: string | null, options?: { limit?: number | null; after?: string | null; between?: readonly [string, string] | null; reverse?: boolean }): Promise<Record<string, Value>>
```

Resolve the entries whose key matches `pattern`, as an object from key to value, values decoded like `get()`.

**Arguments**

- `match`: How `pattern` selects keys. With `null` for `match` and `pattern`, give one of the options.
- `pattern`: The pattern, without whitespace.
- `limit`: Return only the entries of the `limit` smallest keys.
- `after`: Return only the keys that sort after this one, or before it with `reverse`: the last key of the previous page.
- `between`: Return only the keys from the first one to the second one, both included.
- `reverse`: Return the last keys first; with `limit`, the `limit` largest ones.

**Rejects with**

- `PayloadTooLargeError`: The reply would exceed 64 MiB: read it [page by page](guide.md#reading-page-by-page), with `limit` and `after`.

#### `client.jget()`

```ts
client.jget(key: string, pointer: string, options?: { default?: Value; raw?: boolean }): Promise<Value>
```

Resolve a part of the JSON value of `key`, without receiving the rest.

**Arguments**

- `key`: The key.
- `pointer`: A JSON Pointer, such as `/address/city` or `/tags/0`; `""` is the whole document.
- `default`: Returned when the key or that part does not exist; `null` by default. A JSON `null` also gives `null`.
- `raw`: Return the JSON text exactly, without decoding (a string keeps its quotes).

**Rejects with**

- `InvalidPointerError`: `pointer` does not start with `/`, or has a `~` not followed by `0` or `1`.
- `NotJsonError`: The value of `key` is not JSON.

#### `client.jfind()`

```ts
client.jfind(prefix: string, pointer: string, value: Value, options?: { limit?: number | null; after?: string | null; between?: readonly [string, string] | null; reverse?: boolean }): Promise<Record<string, Value>>
```

Resolve the entries whose JSON holds `value` at `pointer`, as an object from key to value, without reading the others.

The server needs an index: an entry of its [`JsonIndexes`](https://github.com/ZestDB-HQ/ZestDB/blob/main/docs/configuration.md#json-indexes) with this `prefix` and this `pointer`.

**Arguments**

- `prefix`: The prefix of the index: only the keys that start with it are found.
- `pointer`: The JSON Pointer of the index, such as `/address/city`.
- `value`: A string, a number, a boolean or `null`. Like in `jset()`, `"42"` is a text.
- `limit`: Return only the entries of the `limit` smallest keys.
- `after`: Return only the keys that sort after this one, or before it with `reverse`.
- `between`: Return only the keys from the first one to the second one, both included.
- `reverse`: Return the last keys first.

**Rejects with**

- `IndexNotFoundError`: The server has no such index.
- `PayloadTooLargeError`: The reply would exceed 64 MiB: read it [page by page](guide.md#reading-page-by-page), with `limit` and `after`.

#### `client.info()`

```ts
client.info(): Promise<Info>
```

Resolve the database summary. Allowed to the read role.

#### `client.help()`

```ts
client.help(): Promise<string>
```

Resolve the server's help text.

#### `client.set()`

```ts
client.set(key: string, value: Value, options?: { ttl?: Duration | null; expireAt?: Timestamp | null }): Promise<null>
```

Store `value` under `key`, replacing any previous value and TTL.

A string is stored as is, and a `Uint8Array` too; any other value as JSON.

**Arguments**

- `key`: The key.
- `value`: The value.
- `ttl`: Expire the key after this many seconds (`setex`).
- `expireAt`: Expire the key at this date (`setexat`).

**Rejects with**

- `RangeError`: Both `ttl` and `expireAt` are given.
- `TypeError`: `value` cannot be converted to JSON (`undefined`, a function, a `bigint`).

#### `client.setnx()`

```ts
client.setnx(key: string, value: Value, options?: { ttl?: Duration | null }): Promise<boolean>
```

Store `value` under `key` only if the key does not exist; an expired key counts as absent.

**Arguments**

- `key`: The key.
- `value`: The value, converted like in `set()`.
- `ttl`: Expire the key after this many seconds, set along with the value.

**Resolves**

True if the key was created, false if it already existed.

#### `client.cas()`

```ts
client.cas(key: string, expected: string | Uint8Array, newValue: Value): Promise<boolean>
```

Replace the value of `key` with `newValue` only if it currently equals `expected`.

The TTL is kept.

**Arguments**

- `key`: The key.
- `expected`: The stored text, compared byte for byte.
- `newValue`: The new value, converted like in `set()`.

**Resolves**

True if the value was replaced, false if it differed.

**Rejects with**

- `TypeError`: `expected` is neither a string nor a `Uint8Array`.

#### `client.incr()`

```ts
client.incr(key: string, amount?: number | bigint): Promise<number>
```

Atomically add `amount` (1 by default) to the integer stored at `key` and resolve the result.

A missing key counts as 0; the TTL is kept. A result beyond `Number.MAX_SAFE_INTEGER` loses precision.

**Rejects with**

- `NotAnIntegerError`: The stored value is not a 64-bit integer.
- `IntegerOverflowError`: The result would leave the 64-bit integer range.

#### `client.decr()`

```ts
client.decr(key: string, amount?: number | bigint): Promise<number>
```

Atomically subtract `amount` (1 by default) from the integer stored at `key` and resolve the result.

A missing key counts as 0; the TTL is kept. A result beyond `Number.MAX_SAFE_INTEGER` loses precision.

**Rejects with**

- `NotAnIntegerError`: The stored value is not a 64-bit integer.
- `IntegerOverflowError`: The result would leave the 64-bit integer range.

#### `client.delete()`

```ts
client.delete(key: string): Promise<boolean>
```

Delete `key`. Resolve true if it existed.

#### `client.deleteIf()`

```ts
client.deleteIf(key: string, expected: string | Uint8Array): Promise<boolean>
```

Delete `key` only if its value currently equals `expected`.

**Arguments**

- `key`: The key.
- `expected`: The stored text, compared byte for byte.

**Resolves**

True if the key was deleted, false if its value differed or it did not exist.

**Rejects with**

- `TypeError`: `expected` is neither a string nor a `Uint8Array`.

#### `client.getdel()`

```ts
client.getdel(key: string, options?: { default?: Value; raw?: boolean }): Promise<Value>
```

Delete `key` and resolve the value it had: only one client gets it.

**Arguments**

- `key`: The key.
- `default`: Returned when the key does not exist or has expired; `null` by default. A stored `null` also gives `null`.
- `raw`: Return the stored text exactly, without JSON decoding.

#### `client.getex()`

```ts
client.getex(key: string, duration: Duration, options?: { default?: Value; raw?: boolean }): Promise<Value>
```

Resolve the value of `key` and make it expire after `duration` seconds: a session that lasts as long as it is used.

Needs the write role.

**Arguments**

- `key`: The key.
- `duration`: The new TTL, which replaces the current one.
- `default`: Returned when the key does not exist or has expired; `null` by default. A stored `null` also gives `null`.
- `raw`: Return the stored text exactly, without JSON decoding.

#### `client.take()`

```ts
client.take(match?: Match | string | null, pattern?: string | null, options?: { limit?: number | null; after?: string | null; between?: readonly [string, string] | null; reverse?: boolean }): Promise<Record<string, Value>>
```

Delete the first keys matching `pattern` and resolve their entries, as an object from key to value: two clients never get the same key.

An empty object means that no key is left. The entries are lost if the reply never arrives.

**Arguments**

- `match`: How `pattern` selects keys. With `null` for `match` and `pattern`, give one of the options.
- `pattern`: The pattern, without whitespace.
- `limit`: Take up to `limit` keys, together; 1 by default.
- `after`: Take only the keys that sort after this one, or before it with `reverse`.
- `between`: Take only the keys from the first one to the second one, both included.
- `reverse`: Take the last keys, the last one first.

**Rejects with**

- `ReadFailedError`: A value is damaged on the server's disk: nothing was deleted, and `response` holds its key.
- `ScriptingError`: An `after` trigger failed: the keys are deleted, and `response` holds their entries.
- `PayloadTooLargeError`: The reply would exceed 64 MiB: nothing was deleted.

#### `client.getset()`

```ts
client.getset(key: string, newValue: Value, options?: { default?: Value; raw?: boolean }): Promise<Value>
```

Store `newValue` under `key` like `set()`, removing any TTL, and resolve the value it replaced.

**Arguments**

- `key`: The key.
- `newValue`: The new value, converted like in `set()`.
- `default`: Returned when the key did not exist, or held an empty value; `null` by default. A stored `null` also gives `null`.
- `raw`: Return the replaced text exactly, without JSON decoding.

**Rejects with**

- `TypeError`: `newValue` cannot be converted to JSON (`undefined`, a function, a `bigint`).

#### `client.jset()`

```ts
client.jset(key: string, pointer: string, newValue: Value): Promise<boolean>
```

Replace or add a part of the JSON value of `key`. The rest and the TTL are kept.

**Arguments**

- `key`: The key.
- `pointer`: A JSON Pointer; `/tags/-` appends to the array `tags`.
- `newValue`: The new part. Unlike in `set()`, a string is a JSON string too: `"42"` stays a text.

**Resolves**

True if it was written, false if the key, or the parent of that part, does not exist.

**Rejects with**

- `InvalidPointerError`: `pointer` does not start with `/`, or has a `~` not followed by `0` or `1`.
- `NotJsonError`: The value of `key` is not JSON.
- `TypeError`: `newValue` cannot be converted to JSON (`undefined`, a function, a `bigint`).

#### `client.jdel()`

```ts
client.jdel(key: string, pointer: string): Promise<boolean>
```

Delete a part of the JSON value of `key`. The rest and the TTL are kept.

**Arguments**

- `key`: The key.
- `pointer`: A JSON Pointer, other than `""`: use `delete()` for the whole value.

**Resolves**

True if it was deleted, false if the key or that part does not exist.

**Rejects with**

- `InvalidPointerError`: `pointer` is empty, does not start with `/`, or has a `~` not followed by `0` or `1`.
- `NotJsonError`: The value of `key` is not JSON.

#### `client.jincr()`

```ts
client.jincr(key: string, pointer: string, amount?: number | bigint): Promise<number>
```

Atomically add `amount` (1 by default, may be negative) to an integer of the JSON value of `key` and resolve the result.

A missing field counts as 0. The rest and the TTL are kept. A result beyond `Number.MAX_SAFE_INTEGER` loses precision.

**Rejects with**

- `KeyNotFoundError`: The key does not exist.
- `PathNotFoundError`: The parent of that field does not exist.
- `NotAnIntegerError`: The field is not a 64-bit integer.
- `IntegerOverflowError`: The result would leave the 64-bit integer range.
- `NotJsonError`: The value of `key` is not JSON.

#### `client.expire()`

```ts
client.expire(key: string, duration: Duration): Promise<boolean>
```

Make `key` expire after `duration` seconds. Resolve false if the key does not exist.

#### `client.expireat()`

```ts
client.expireat(key: string, when: Timestamp): Promise<boolean>
```

Make `key` expire at `when`. Resolve false if the key does not exist.

#### `client.persist()`

```ts
client.persist(key: string): Promise<boolean>
```

Remove the TTL of `key`. Resolve false if the key does not exist.

#### `client.setBy()`

```ts
client.setBy(match: Match | string, pattern: string, value: Value, options?: { limit?: number | null }): Promise<number>
```

Store `value` in every key matching `pattern` and resolve how many keys changed.

Each key keeps its TTL.

**Arguments**

- `match`: How `pattern` selects keys.
- `pattern`: The pattern, without whitespace.
- `value`: The value, converted like in `set()`.
- `limit`: Change only the `limit` smallest matching keys.

#### `client.deleteBy()`

```ts
client.deleteBy(match: Match | string, pattern: string, options?: { limit?: number | null }): Promise<number>
```

Delete every key matching `pattern` and resolve how many were deleted.

**Arguments**

- `match`: How `pattern` selects keys.
- `pattern`: The pattern, without whitespace.
- `limit`: Delete only the `limit` smallest matching keys.

#### `client.call()`

```ts
client.call(fn: string, ...args: Value[]): Promise<Value>
```

Run a Lua function registered by a script and resolve its result, decoded like `get()`.

Each argument is sent as a string; a non-string argument is converted to JSON first. Needs the write role.

**Rejects with**

- `FunctionNotFoundError`: No registered function has this name.
- `ScriptError`: The function raised an error; `message` holds it.
- `TriggerRejectedError`: A trigger rejected a write of the function.
- `ScriptLimitExceededError`: The function exceeded its instruction, memory or nesting limit.

## Admin

The admin commands, reached as `client.admin`; they share the client's connection.

They need the admin role: a user without it gets PermissionDeniedError on the first call. If the server cannot write its `config.yaml`, the `user...` commands change nothing and reject with WriteFailedError.

#### `client.admin.userAdd()`

```ts
client.admin.userAdd(name: string, password: string, role?: Role | string, options?: { keyPrefix?: string | null }): Promise<null>
```

Create a user.

**Arguments**

- `name`: 1 to 64 printable ASCII characters, without `.`, space, quote or backslash.
- `password`: The password. It travels in the command: without TLS, this warns.
- `role`: The user's role; `Role.WRITE` by default.
- `keyPrefix`: Limit the user to the keys that start with it, such as `app1:`; `null` for every key.

**Rejects with**

- `UserExistsError`: A user of that name already exists.
- `InvalidRoleError`: The role is unknown, or cannot have a `keyPrefix` (`admin`, `replica`).

#### `client.admin.userPasswd()`

```ts
client.admin.userPasswd(name: string, password: string): Promise<null>
```

Change a user's password and close its open connections.

The password travels in the command: without TLS, this warns.

**Rejects with**

- `UserNotFoundError`: No user of that name.

#### `client.admin.userRole()`

```ts
client.admin.userRole(name: string, role: Role | string): Promise<null>
```

Change a user's role; its open connections get it from their next command.

**Rejects with**

- `UserNotFoundError`: No user of that name.
- `InvalidRoleError`: The role is unknown, or the user has a key prefix and it is `admin` or `replica`.
- `LastAdminError`: The change would leave no admin.

#### `client.admin.userPrefix()`

```ts
client.admin.userPrefix(name: string, keyPrefix: string | null): Promise<null>
```

Limit a `read` or `write` user to some keys, and close its open connections.

**Arguments**

- `name`: The user.
- `keyPrefix`: The user only reaches the keys that start with it, such as `app1:`; `null` for every key.

**Rejects with**

- `UserNotFoundError`: No user of that name.
- `InvalidRoleError`: The user is an `admin` or a `replica`.

#### `client.admin.userDel()`

```ts
client.admin.userDel(name: string): Promise<null>
```

Delete a user and close its open connections.

**Rejects with**

- `UserNotFoundError`: No user of that name.
- `LastAdminError`: The change would leave no admin.

#### `client.admin.users()`

```ts
client.admin.users(): Promise<User[]>
```

Resolve the users and their roles, sorted by name.

#### `client.admin.clients()`

```ts
client.admin.clients(): Promise<ClientInfo[]>
```

Resolve the open connections to the server, the oldest first.

#### `client.admin.clientsKill()`

```ts
client.admin.clientsKill(id: number): Promise<boolean>
```

Close a connection at once, whatever it is doing. The client may connect again.

**Arguments**

- `id`: The `id` of a [`ClientInfo`](#clientinfo).

**Resolves**

True if it was closed, false if no open connection has this id.

#### `client.admin.slowlog()`

```ts
client.admin.slowlog(): Promise<SlowCommand[]>
```

Resolve the latest commands slower than the server's `SlowLogThreshold`, the newest first.

#### `client.admin.slowlogClear()`

```ts
client.admin.slowlogClear(): Promise<number>
```

Forget the slow commands. Resolve how many there were.

#### `client.admin.scriptLoad()`

```ts
client.admin.scriptLoad(name: string, code: string): Promise<null>
```

Save a Lua script as `<DbPath>/scripts/<name>.lua` and register what it defines.

A script of the same name is replaced; if the new one fails to load, the old one stays.

**Arguments**

- `name`: 1 to 64 letters, digits, `_` or `-`.
- `code`: The Lua source.

**Rejects with**

- `ScriptError`: The script could not be loaded; `message` says why.

#### `client.admin.scriptReload()`

```ts
client.admin.scriptReload(name?: string | null): Promise<ReloadResult>
```

Reload `<DbPath>/scripts/<name>.lua` after editing it on disk, or the whole folder.

**Arguments**

- `name`: The script to reload; without it, every script of the folder is reloaded.

**Rejects with**

- `ScriptNotFoundError`: The script file does not exist.
- `ScriptError`: The script could not be loaded.

#### `client.admin.scriptDel()`

```ts
client.admin.scriptDel(name: string): Promise<null>
```

Delete a script with its functions and triggers.

**Rejects with**

- `ScriptNotFoundError`: No script of that name.

#### `client.admin.scripts()`

```ts
client.admin.scripts(): Promise<ScriptList>
```

Resolve the loaded scripts, functions and triggers.

#### `client.admin.getConfig()`

```ts
client.admin.getConfig(): Promise<Record<string, any>>
```

Resolve the active configuration, as the server sends it.

#### `client.admin.setConfig()`

```ts
client.admin.setConfig(param: ConfigParam | string, value: string | number | boolean): Promise<null>
```

Change a configuration parameter at once; the server also writes it to `config.yaml`.

**Arguments**

- `param`: The parameter, named as the server names it.
- `value`: Sent with `String()`, so a boolean becomes `true` / `false`; no whitespace.

**Rejects with**

- `UnknownConfigParamError`: The parameter does not exist.
- `InvalidConfigValueError`: The value is invalid or out of range.
- `ConfigNotReloadableError`: The parameter only changes in `config.yaml`, after a restart.
- `WriteFailedError`: `config.yaml` could not be written: the change only lasts until the next restart.

#### `client.admin.reload()`

```ts
client.admin.reload(): Promise<null>
```

Reload the configuration from `config.yaml`.

**Rejects with**

- `ReloadFailedError`: The file could not be read; the current configuration is kept.
- `ConfigNotReloadableError`: It changes a setting that needs a restart; the current configuration is kept.

#### `client.admin.flush()`

```ts
client.admin.flush(): Promise<null>
```

Force in-memory data to disk and clear the WAL.

#### `client.admin.save()`

```ts
client.admin.save(): Promise<null>
```

Create a zip archive of the database.

The server does not return its name: use `(await listSaves()).at(-1)` or `(await info()).lastArchive`.

**Rejects with**

- `ArchiveFailedError`: The archive could not be created, or another one is in progress.

#### `client.admin.listSaves()`

```ts
client.admin.listSaves(): Promise<string[]>
```

Resolve the archive file names, oldest first.

#### `client.admin.restore()`

```ts
client.admin.restore(archive: string): Promise<null>
```

Replace the whole database with an archive. Everything written since it is lost.

**Arguments**

- `archive`: A file name from `listSaves()`, not a path.

**Rejects with**

- `ArchiveNotFoundError`: No such archive.
- `InvalidArchiveError`: The archive is unreadable; the database is left unchanged.
- `RestoreFailedError`: The restore failed; the database keeps its data.
- `ReplicaReadOnlyError`: The server is a replica.

## Pipeline

Commands queued and sent in one frame: one round trip and one WAL write on the server.

Create it with `client.pipeline()`. Every command method of Client (and of `pipeline.admin`) checks its arguments, queues the command and returns the pipeline, so calls chain. An invalid argument throws at once. `execute()` sends the queue. It is not a transaction: each command succeeds or fails alone. Disposed with `using`, a queue left unexecuted is discarded.

**Properties**

- `admin`: The admin commands (a `PipelineAdmin`), queued in this pipeline.
- `raiseOnError`: If true, `execute()` rejects with the first error; otherwise errors are returned in the result list.
- `length`: The number of queued commands.

Every command method of [Client](#commands) and [Admin](#admin) is also available on a pipeline (admin ones as `pipeline.admin.*`): it queues the command and returns the pipeline.

```ts
pipeline.set("a", "1").incr("a").admin.flush(); // returns the pipeline
```

#### `pipeline.execute()`

```ts
pipeline.execute(): Promise<unknown[]>
```

Send the queue in one frame and resolve one result per command, in order.

Each result is converted as the matching Client method converts it. The queue is emptied, even when the call rejects.

**Rejects with**

- `ZestError`: With `raiseOnError`, the first failed command's error; its `results` property holds every result, failed commands as errors.
- `PayloadTooLargeError`: The frame would exceed 64 MiB; nothing is sent. It is also the error of the commands that follow 64 MiB of replies: the server does not run them.
- `ConnectionError`: The connection failed; the commands are not replayed.

#### `pipeline.reset()`

```ts
pipeline.reset(): void
```

Empty the queue without sending anything. `pipeline[Symbol.dispose]()` does the same, for `using`.

#### `PipelineAdmin`

The admin commands of a pipeline, reached as `pipeline.admin`.

Each method queues its command in the pipeline and returns the pipeline, like Pipeline's own methods.

## Transaction

Writes applied together, or not at all. Create it with `client.transaction()`.

Each method checks its arguments, queues the command and returns the transaction, so calls chain. An invalid argument throws at once. Nothing is sent, and nothing is locked on the server, before `execute()`. Disposed with `using`, a queue left unexecuted is discarded.

| Method | Effect |
| --- | --- |
| `transaction.check(key, expected)` | Apply the transaction only if the stored text of `key` equals `expected`, or, with `null`, if the key does not exist. |
| `transaction.set(key, value, options?)` | Queue a [`set()`](#clientset). |
| `transaction.getset(key, newValue, options?)` | Queue a [`getset()`](#clientgetset). |
| `transaction.delete(key)` | Queue a [`delete()`](#clientdelete). A missing key does not stop the transaction. |
| `transaction.getdel(key, options?)` | Queue a [`getdel()`](#clientgetdel). A missing key does not stop the transaction. |
| `transaction.setnx(key, value, options?)` | Queue a [`setnx()`](#clientsetnx). An existing key stops the transaction. |
| `transaction.cas(key, expected, newValue)` | Queue a [`cas()`](#clientcas). Another value stops the transaction. |
| `transaction.deleteIf(key, expected)` | Queue a [`deleteIf()`](#clientdeleteif). A missing key or another value stops the transaction. |
| `transaction.incr(key, amount?)` | Queue an [`incr()`](#clientincr). |
| `transaction.decr(key, amount?)` | Queue a [`decr()`](#clientdecr). |
| `transaction.jset(key, pointer, newValue)` | Queue a [`jset()`](#clientjset). A missing key or parent stops the transaction. |
| `transaction.jdel(key, pointer)` | Queue a [`jdel()`](#clientjdel). A missing key or part stops the transaction. |
| `transaction.jincr(key, pointer, amount?)` | Queue a [`jincr()`](#clientjincr). A missing key or parent stops the transaction. |
| `transaction.getex(key, duration, options?)` | Queue a [`getex()`](#clientgetex). A missing key does not stop the transaction. |
| `transaction.expire(key, duration)` | Queue an [`expire()`](#clientexpire). A missing key does not stop the transaction. |
| `transaction.expireat(key, when)` | Queue an [`expireat()`](#clientexpireat). A missing key does not stop the transaction. |
| `transaction.persist(key)` | Queue a [`persist()`](#clientpersist). A missing key does not stop the transaction. |
| `transaction.reset()` | Empty the queue without sending anything. |

`transaction.length` is the number of queued commands.

#### `transaction.execute()`

```ts
transaction.execute(): Promise<unknown[]>
```

Send the transaction and resolve one result per command, in order, once it is applied.

Each result is converted as the matching Client method converts it. The queue is emptied, even when the call rejects. If an `after` trigger of the server fails, its error is in the list: the transaction stays applied.

**Rejects with**

- `TransactionConflictError`: A `check`, `setnx`, `cas` or `deleteIf` failed, and nothing was applied: read the values again and retry. Its `index` property is the position of that command, from 0.
- `WalWriteFailedError`: The transaction was applied but may be lost if the server crashes.
- `ZestError`: The server refused a command, the error's `command`, and nothing was applied.
- `ConnectionError`: The connection failed: the transaction was applied entirely, or not at all.

## Observer

The changes of some keys, on a connection of its own. Create it with `client.observe()`.

Iterate it with `for await`: each turn waits for the next change and gives an [`Event`](#event). Leaving the loop closes the connection, as do `close()` and `using`.

A lost connection rejects with ConnectionError (TimeoutError if the server went silent) and ends the observer. It never reconnects by itself: observe again with `resume: observer.position` to get the changes made meanwhile or, if the server no longer has them, observe then read the keys again. The server also closes the connection after a `restore`, when the user is deleted or changes password, and when the events are read too slowly.

#### `observer.next()`

```ts
observer.next(): Promise<IteratorResult<Event, undefined>>
```

Wait for the next change. `done` is true once the observer is closed.

#### `observer.position`

```ts
observer.position: Position | null
```

Where to `resume` from after a lost connection: the last change given by the iteration. It stays readable once the observer is closed. `null` if the server is too old to resume.

#### `observer.observe()`

```ts
observer.observe(match: Match, keys: string, options?: { on?: EventType | readonly EventType[] | null; resume?: Position | null }): Promise<void>
```

Also follow the keys matching `keys`, on the same connection (64 patterns at most). It may be called while the loop waits for a change.

A change that several patterns select is received once. The options and the errors are those of [`client.observe()`](#clientobserve). A refusal by the server leaves the observer as it was. To resume an observer of several patterns, give its `position` to each of them.

**Rejects with**

- `PayloadTooLargeError`: The observer already has 64 patterns.
- `ConnectionError`: The observer is closed, or the server is too old and closed the connection.

#### `observer.close()`

```ts
observer.close(): void
```

Close the connection and end the iteration in progress. Calling it again does nothing.

## Module functions

### `quote()`

```ts
quote(value: string): string
```

Put a value between double quotes, escaping `\` and `"` the way the server reads them.

### `token()`

```ts
token(username: string, password: string): string
```

The sha256(username + password) token sent to authenticate.

### `errorForCode()`

```ts
errorForCode(code: number): typeof ZestError
```

Return the error class for a return code; an unknown code maps to its family, else ZestError.

### `replicationLag()`

```ts
replicationLag(primary: Client, replica: Client): Promise<number>
```

Writes the replica still has to apply: the primary's `nextSeq` minus the replica's.

**Rejects with**

- `RangeError`: One of the servers does not have replication enabled.

## Enums

Each enum is a constant object with a TypeScript type of the same name, the union of its values. An equal string (or number, for `ReturnCode`) is accepted anywhere.

```ts
const m: Match = Match.PREFIX; // "sw"
```

### `Match`

How a pattern selects keys in `count`, `keys`, `getBy`, `take`, `setBy`, `deleteBy` and `observe`.

| Member | Value | Meaning |
| --- | --- | --- |
| `EXACT` | `"eq"` | The key equals the pattern. |
| `PREFIX` | `"sw"` | The key starts with the pattern. |
| `SUFFIX` | `"ew"` | The key ends with the pattern. |
| `CONTAINS` | `"ct"` | The key contains the pattern. |
| `REGEX` | `"re"` | The whole key matches an ECMAScript regex, without back-references. |

### `EventType`

What happened to a key, in an `Event`.

| Member | Value | Meaning |
| --- | --- | --- |
| `SET` | `"set"` | A value was written, by any command: `set`, `setnx`, `cas`, `getset`, `jset`, `jdel`, `jincr`, `incr`, `setBy`, a transaction, a script... |
| `DELETE` | `"del"` | The key was deleted, by `delete`, `deleteIf`, `getdel`, `take`, `deleteBy` or a transaction. |
| `EXPIRE` | `"expire"` | The key reached the end of its TTL. Only received when `on` asks for it. |

### `Role`

A user's role: what commands it may run.

| Member | Value | Meaning |
| --- | --- | --- |
| `READ` | `"read"` | Read commands and `info`. |
| `WRITE` | `"write"` | Read and write commands, and `call`. |
| `ADMIN` | `"admin"` | Every command, including those of `client.admin`. |
| `REPLICA` | `"replica"` | Only the replication handshake, for a replica server. |

### `ClientKind`

What a connection is used for, in `ClientInfo.kind`.

| Member | Value | Meaning |
| --- | --- | --- |
| `CLIENT` | `"client"` | An ordinary connection. |
| `OBSERVER` | `"observer"` | The link of an `observe`. |
| `REPLICA` | `"replica"` | The link of a replica server. |

### `ReplicationRole`

The replication role of a server, in `Info.replication`.

| Member | Value |
| --- | --- |
| `PRIMARY` | `"primary"` |
| `REPLICA` | `"replica"` |

### `ConfigParam`

Parameters `client.admin.setConfig()` can change at runtime; values are the server's names.

| Member | Value |
| --- | --- |
| `SEG_SIZE` | `"SegSize"` |
| `MAX_KEY_SIZE` | `"MaxKeySize"` |
| `MAX_VALUE_SIZE` | `"MaxValueSize"` |
| `CACHE_SIZE` | `"CacheSize"` |
| `COMPACTING_INTERVAL` | `"CompactingInterval"` |
| `FLUSH_INTERVAL` | `"FlushInterval"` |
| `NETWORK_VALIDATION` | `"NetworkValidationStr"` |
| `IS_DEBUG` | `"isDebug"` |
| `JSON_ONLY` | `"jsonOnly"` |
| `READ_ONLY` | `"readOnly"` |
| `ARCHIVE_CREATION_DELAY` | `"ArchiveCreationDelay"` |
| `AUTO_ARCHIVE_SAVING` | `"AutoArchiveSaving"` |

`setConfig()` also takes `"CacheMemory"` and `"IndexMemory"`, in bytes, which are not here.

### `ReturnCode`

The server return codes this client knows, named after `ResultType::Code`; each non-zero one has its error class.

Members are named after the server's codes (`SUCCESS: 0`, `KEY_NOT_FOUND: 200`, ...); see the [errors table](#server-return-codes) for every code.

## Result objects

`Reply` is a class; the others are plain read-only objects, described by TypeScript interfaces.

### `Reply`

Properties: `code, response, affectedRows, rawResponse`

One server reply, as resolved by `client.executeCommand()`.

- `code`: The return code; a code this client does not know is kept as is.
- `response`: The decoded `response` field: a string, a `Buffer` for a value that is not UTF-8, or an array or object for bulk commands.
- `affectedRows`: The number of entries read or modified.
- `rawResponse`: The response exactly as the server sent it, in base64 for a value that is not UTF-8.

#### `Reply.ok`

*Getter* → `boolean`

True if the command succeeded (code 0).

### `Event`

Properties: `type, key, value, seq`

A change of a key, received from `client.observe()`.

- `type`: Whether a value was written, or the key deleted or expired.
- `key`: The key.
- `value`: The new value, decoded like `get()`; `null` for a deletion or an expiry. A stored `null` also gives `null`: check `type`.
- `seq`: The sequence number of the change. It grows with gaps, the writes of one transaction share it, and it starts over when the server restarts.

### `Position`

Properties: `historyId, seq`

Where an [Observer](#observer) is in the changes of its server, to resume from there. A plain object, which can be saved as JSON.

- `historyId`: The history the number belongs to: the server draws a new one when it starts and after a `restore`.
- `seq`: The number of the first change to receive.

### `Info`

Properties: `keys, diskBytes, cacheHitRatio, lastArchive, replication, raw`

The database summary resolved by `client.info()`.

- `keys`: Number of keys, counting expired ones until the next compaction drops them.
- `diskBytes`: Size of every file of the database folder.
- `cacheHitRatio`: Share of `get` and `getBy` without a cache miss since startup, and only `get` records misses; `null` before the first read.
- `lastArchive`: The latest archive, or `null`.
- `replication`: The replication state, or `null` when replication is off.
- `raw`: The server's JSON reply, for fields this client does not expose yet.

### `Archive`

Properties: `name, date`

A database archive created by `save`.

- `name`: The archive file name, as `restore()` takes it.
- `date`: When the archive was created, as a `Date`.

### `ReplicationInfo`

Properties: `role, nextSeq, historyId, replicas, connected, primary`

The replication state of a server.

- `role`: Whether the server is a primary or a replica.
- `nextSeq`: On a primary, the sequence number of its next write; on a replica, the next one it expects.
- `historyId`: The primary's history id; `null` on a replica.
- `replicas`: On a primary, the number of replicas streaming from it; `null` on a replica.
- `connected`: On a replica, whether it is linked to its primary; `null` on a primary.
- `primary`: On a replica, the primary's address; `null` on a primary.

### `User`

Properties: `name, role, keyPrefix`

A server user, as listed by `client.admin.users()`.

- `name`: The user name.
- `role`: The user's role.
- `keyPrefix`: The user only reaches the keys that start with it; `null` for every key.

### `ClientInfo`

Properties: `id, user, ip, port, kind, age`

An open connection to the server, as listed by `client.admin.clients()`.

- `id`: Its number, for `client.admin.clientsKill()`; never reused while the server runs.
- `user`: The authenticated user, or `null` before the login.
- `ip`: The client's address.
- `port`: The client's port.
- `kind`: What the connection is used for.
- `age`: Seconds since it was opened.

### `SlowCommand`

Properties: `time, user, ip, command, code, ms`

A slow command, as listed by `client.admin.slowlog()`.

- `time`: When it ended, as a `Date`.
- `user`: Who sent it; `ZestLocalAdmin` for the server's console.
- `ip`: The client's address, or `null` for the server's console.
- `command`: The command, up to 500 characters, with its passwords masked.
- `code`: Its return code.
- `ms`: How long it ran, in milliseconds.

### `ScriptList`

Properties: `scripts, functions, triggers`

The loaded Lua scripts, as listed by `client.admin.scripts()`; each list is sorted by name.

- `scripts`: Script names.
- `functions`: Functions registered for `call`.
- `triggers`: Registered triggers.

### `ReloadResult`

Properties: `loaded, failed`

The outcome of `client.admin.scriptReload()`.

- `loaded`: Scripts loaded or reloaded.
- `failed`: Scripts that failed to load; the server logs why.

## Errors

### `ZestError`

```ts
new ZestError(message?: string, options?: { code?: number | null; response?: unknown; affectedRows?: number; command?: string | null })
```

Base class of every error thrown by zestdb-js. It extends `Error`.

**Properties**

- `name`: The class name, such as `"KeyExistsError"`.
- `code`: The server return code, or `null` for an error raised by the client itself.
- `message`: The Lua error message for codes 600, 603 and 604; empty otherwise.
- `response`: The `response` field of the server reply.
- `affectedRows`: The `affectedRows` field of the server reply.
- `command`: The command that failed, or `null`.
- `results`: Set by `pipeline.execute()`: one result or error per queued command; `null` otherwise.

`toString()` and the stack trace describe the error in full, for example `NotAnIntegerError: code 205, command: incr text 1`.

#### `ZestError.retryable`

*Getter* → `boolean`

True if retrying the same command later may succeed (rate limit or lost connection).

Errors from the server are grouped in families by the hundreds of their code, so you can catch broadly (`DataError`) or precisely (`KeyExistsError`) with `instanceof`. A code this client does not know rejects with its family, or `ZestError`.

```
Error
├── ZestError
│   ├── ConnectionError
│   │   ├── TLSError
│   │   └── TimeoutError
│   ├── ProtocolError
│   ├── RequestError           1xx
│   ├── DataError              2xx
│   ├── AccessError            3xx
│   ├── ConfigError            4xx
│   ├── ServerError            5xx
│   └── ScriptingError         6xx
└── InsecureConnectionWarning  (emitted with process.emitWarning(), never thrown)
```

`ConnectionError` and `TimeoutError` are not JavaScript globals, so the names do not clash. They are unrelated to the `TimeoutError` `DOMException` that `AbortSignal.timeout()` uses.

### Client-side errors

| Class | Description |
| --- | --- |
| `ConnectionError` | The connection could not be opened, or was lost. |
| `TLSError` | The TLS handshake failed or the server certificate was refused. |
| `TimeoutError` | The server did not answer in time. |
| `ProtocolError` | The server sent a reply the client cannot read. |
| `InsecureConnectionWarning` | The connection or a password travels without TLS, or the server certificate is not checked. |

### Server return codes

| Code | Error | Family | Meaning |
| ---: | --- | --- | --- |
| 100 | `NoCommandError` | `RequestError` | The command is empty or only whitespace. |
| 101 | `UnknownCommandError` | `RequestError` | The command, or its sub-command, does not exist. |
| 102 | `MissingKeyError` | `RequestError` | The command needs a key. |
| 103 | `MissingValueError` | `RequestError` | The command needs a value, or `script load` needs the code. |
| 104 | `MissingPatternError` | `RequestError` | A mode was given without a pattern. |
| 105 | `MissingArgumentsError` | `RequestError` | Not enough arguments. |
| 106 | `InvalidModeError` | `RequestError` | `deleteBy()` with an invalid mode, or a regex that is invalid, too complex or uses back-references. Also `observe` when `on` is empty, or when the server is too old for `"expire"`, several events or `resume`. |
| 107 | `InvalidRegexError` | `RequestError` | Invalid mode, or a regex that is invalid, too complex, too slow or uses back-references. |
| 108 | `InvalidLimitError` | `RequestError` | `lim` is not followed by a whole number, or an option of `keys`, `getby`, `take` or `jfind` is unknown. |
| 109 | `InvalidTtlError` | `RequestError` | The TTL is not a positive integer. |
| 110 | `MalformedBatchError` | `RequestError` | A command length in the request frame does not match its content. |
| 111 | `PayloadTooLargeError` | `RequestError` | The request exceeds 64 MiB (1 MiB before authentication), or its reply would: read `keys()`, `getBy()` and `jfind()` [page by page](guide.md#reading-page-by-page). In a pipeline, the commands that follow 64 MiB of replies are not run, and get it too. |
| 112 | `InvalidIncrementError` | `RequestError` | The `incr` / `decr` / `jincr` increment is not an integer. |
| 113 | `InvalidValueFormatError` | `RequestError` | A value is not between double quotes, something follows it, or the command has too many words. |
| 114 | `InvalidPointerError` | `RequestError` | `jget`, `jset`, `jdel` or `jincr` with an invalid JSON Pointer, or `jdel` on the whole document. |
| 200 | `KeyNotFoundError` | `DataError` | The key does not exist, was deleted or has expired. |
| 201 | `InvalidKeyError` | `DataError` | The key is longer than `MaxKeySize`. |
| 202 | `ValueTooLargeError` | `DataError` | The value is longer than `MaxValueSize`. |
| 203 | `EmptyValueError` | `DataError` | `user add` or `user passwd` with an empty password. A server that does not have `take` also refuses an empty value. |
| 204 | `JsonOnlyError` | `DataError` | `jsonOnly` is enabled, or the command is `jset` or `jfind`, and the value is not valid JSON. |
| 205 | `NotAnIntegerError` | `DataError` | `incr` / `decr` / `jincr` on a value, or a field, that is not a 64-bit integer; it is left unchanged. |
| 206 | `IntegerOverflowError` | `DataError` | `incr` / `decr` / `jincr` would leave the 64-bit integer range; the value is left unchanged. |
| 207 | `KeyExistsError` | `DataError` | `setnx` or `check` on an existing key. `setnx()` and `check()` resolve false instead; seen via `executeCommand()`. |
| 208 | `ValueMismatchError` | `DataError` | `cas`, `delif` or `check` found another value. `cas()`, `deleteIf()` and `check()` resolve false instead; seen via `executeCommand()`. |
| 209 | `ArchiveNotFoundError` | `DataError` | `restore`: no such archive in `ArchiveStoragePath`. |
| 210 | `InvalidArchiveError` | `DataError` | `restore`: the archive is unreadable or unsafe; the database is left unchanged. |
| 211 | `TransactionConflictError` | `DataError` | A `check`, `setnx`, `cas` or `deleteIf` of a transaction failed, and nothing was applied. Read the values again and retry. |
| 212 | `NotJsonError` | `DataError` | `jget`, `jset`, `jdel` or `jincr` on a value that is not JSON. |
| 213 | `PathNotFoundError` | `DataError` | The pointer leads nowhere. `jget()` resolves its default instead, `jset()` and `jdel()` false; `jincr()` rejects with it. |
| 214 | `HistoryLostError` | `DataError` | `observe()` cannot `resume`: the server no longer has every change since that position. Observe without `resume`, then read the keys again. |
| 215 | `IndexNotFoundError` | `DataError` | `jfind` with a prefix and a pointer that the server's `JsonIndexes` does not have. |
| 300 | `AuthenticationError` | `AccessError` | Wrong user or password, or the user is locked out for 60 s after 5 failures from this address. |
| 301 | `PermissionDeniedError` | `AccessError` | The user's role does not allow this command, or the key is outside the user's `keyPrefix`. |
| 302 | `SessionRevokedError` | `AccessError` | The user was deleted or its password changed; the connection is closed. |
| 303 | `ReadOnlyError` | `AccessError` | `readOnly` is enabled and the command writes. |
| 304 | `RateLimitedError` | `AccessError` | The user's rate or bandwidth limit is exceeded; the command was not run. Retry later. |
| 305 | `UserExistsError` | `AccessError` | `user add`: a user of that name already exists. |
| 306 | `UserNotFoundError` | `AccessError` | No user of that name. |
| 307 | `InvalidUserNameError` | `AccessError` | The user name is empty, too long, or holds a `.`, whitespace, a quote, a backslash or a non-ASCII character. |
| 308 | `InvalidRoleError` | `AccessError` | The role is not `read`, `write`, `admin` or `replica`, or one of the last two for a user with a key prefix. |
| 309 | `LastAdminError` | `AccessError` | The change would leave no admin. |
| 310 | `ReplicaNotAllowedError` | `AccessError` | `replicate`: the replica's address is not in `allowedReplicas`. |
| 311 | `NotPrimaryError` | `AccessError` | `replicate`: this instance is itself a replica. |
| 312 | `ReplicaReadOnlyError` | `AccessError` | A write, `call` or `restore` sent to a replica. |
| 313 | `ClientNotFoundError` | `AccessError` | `clients kill`: no open connection has this id. `clientsKill()` resolves false instead. |
| 400 | `UnknownConfigParamError` | `ConfigError` | Unknown `scfg` parameter. |
| 401 | `InvalidConfigValueError` | `ConfigError` | The `scfg` value is invalid or out of range. |
| 402 | `ConfigNotReloadableError` | `ConfigError` | The setting cannot change at runtime: edit `config.yaml` and restart. |
| 403 | `ReloadFailedError` | `ConfigError` | `config.yaml` could not be read; the current configuration is kept. |
| 500 | `InternalError` | `ServerError` | The command raised an unexpected exception on the server. |
| 501 | `ReadFailedError` | `ServerError` | The value could not be read, failed its checksum, or could not be decompressed. |
| 502 | `WriteFailedError` | `ServerError` | The value, a script file or `config.yaml` could not be written. |
| 503 | `WalWriteFailedError` | `ServerError` | The write was applied but could not be logged in the WAL. |
| 504 | `ArchiveFailedError` | `ServerError` | `save` could not create the archive, or an archive or restore is in progress. |
| 505 | `RestoreFailedError` | `ServerError` | `restore` failed; the database keeps its previous data. |
| 506 | `ServerError` | `ServerError` | The key is new and the server has reached its `IndexMemory`. The existing keys can still be changed and deleted. |
| 600 | `ScriptError` | `ScriptingError` | A script failed to load or raised an error; `message` holds the Lua error. |
| 601 | `ScriptNotFoundError` | `ScriptingError` | No script of that name. |
| 602 | `FunctionNotFoundError` | `ScriptingError` | `call`: no registered function of that name. |
| 603 | `TriggerRejectedError` | `ScriptingError` | A `before` trigger rejected the write; `message` holds the Lua error. |
| 604 | `ScriptLimitExceededError` | `ScriptingError` | A script exceeded its instruction, memory or nesting limit; see `message`. |

`PayloadTooLargeError` (111) is also thrown by the client itself, before sending a request that is too large; the server would close the connection.

## Constants and types

### Constants

| Name | Value | Meaning |
| --- | --- | --- |
| `DEFAULT_PORT` | `7321` | The server's default TCP port (`DBPort`). |
| `DEFAULT_TIMEOUT` | `5` | Default timeout, in seconds, for connecting and for each reply. |
| `MAX_KEY_SIZE` | `256` | The server's internal key size limit, in UTF-8 bytes; the configured `MaxKeySize` may be lower. |
| `OBSERVE_TIMEOUT` | `5` | Seconds without anything from the server, which sends a heartbeat every second, before `observe()` gives up. |
| `MAX_USERNAME_LENGTH` | `64` | Longest user name the server accepts. |
| `MAX_REQUEST_SIZE` | `64 * 1024 * 1024` | Largest request payload after authentication, in bytes. |
| `MAX_AUTH_REQUEST_SIZE` | `1024 * 1024` | Largest request payload before authentication, in bytes. |
| `MAX_SCRIPT_NESTING` | `16` | Deepest nesting of Lua `zest.call` calls and triggers. |
| `TTL_PERSISTENT` | `-1` | `ttl()` result for a key without a TTL. |
| `TTL_MISSING` | `-2` | `ttl()` result for a key that does not exist. |
| `version` | `"x.y.z"` | The package version, read from its `package.json`. |

### Types

These are TypeScript types only; they do not exist at runtime.

| Type | Definition | Meaning |
| --- | --- | --- |
| `Value` | `string \| number \| boolean \| null \| object` | A value sent to or read from the server. A value that is neither a string nor a `Uint8Array` is stored as JSON. |
| `Key` | `string` | A key: a non-empty string without whitespace. |
| `Duration` | `number` | A relative duration, in whole seconds. |
| `Timestamp` | `number \| Date` | An absolute date: milliseconds since the Unix epoch, or a `Date`. |
| `ConnectOptions` | | The options of [`connect()`](#connect). |
| `GetOptions` | `{ default?, raw? }` | The options of [`client.get()`](#clientget), `jget()`, `getdel()`, `getex()` and `getset()`. |
| `SetOptions` | `{ ttl?, expireAt? }` | The options of [`client.set()`](#clientset). |
| `LimitOptions` | `{ limit? }` | The options of `setBy()` and `deleteBy()`. |
| `PageOptions` | `{ limit?, after?, between?, reverse? }` | The options of `keys()`, `getBy()`, `take()` and `jfind()`. |
| `ObserveOptions` | `{ on?, resume?, raw? }` | The options of [`client.observe()`](#clientobserve). |
| `UserOptions` | `{ keyPrefix? }` | The options of [`client.admin.userAdd()`](#clientadminuseradd). |
| `PipelineOptions` | `{ raiseOnError? }` | The options of [`client.pipeline()`](#clientpipeline). |
