# Guide

This guide walks through the `zestdb-js` package. Every function, class and error is listed in the [API reference](api.md). For the server itself (commands, configuration, protocol), see the [ZestDB documentation](https://github.com/ZestDB-HQ/ZestDB/tree/main/docs).

- [Installing](#installing)
- [Connecting](#connecting)
- [Keys and values](#keys-and-values)
- [JSON fields](#json-fields)
- [Expiration](#expiration)
- [Atomic operations](#atomic-operations)
- [Pattern commands](#pattern-commands)
- [Following changes](#following-changes)
- [Lua functions](#lua-functions)
- [Pipelines](#pipelines)
- [Transactions](#transactions)
- [Administration](#administration)
- [Errors](#errors)
- [Connections and concurrency](#connections-and-concurrency)
- [Replication](#replication)
- [Coming from zestdb-py](#coming-from-zestdb-py)

## Installing

The package is published on npm as `zestdb-js`. It needs Node.js 22.18 or later, has no dependencies, and ships its TypeScript types. It is an ES module.

```bash
npm install zestdb-js
```

## Connecting

`connect()` opens the TCP connection, runs the TLS handshake if asked, authenticates, and resolves a ready `Client`. Close it with `close()`, or let `await using` (Node.js 24) close it at the end of the block.

```js
import * as zestdb from "zestdb-js";

await using client = await zestdb.connect("db.example.com", {
  username: "bob",
  password: "s3cret",
  tls: true,
  cert: "/etc/zestdb/ca.pem",
});
await client.set("greeting", "hello");
```

On Node.js 22, close the client yourself:

```js
const client = await zestdb.connect("localhost", { username: "bob", password: "s3cret" });
try {
  await client.set("greeting", "hello");
} finally {
  await client.close();
}
```

- `host` defaults to `"localhost"` (pass `undefined` to use it) and `port` to `7321`. Every other setting goes in the options object.
- The password is never sent as is: the client sends `sha256(username + password)`.
- `tls: true` encrypts the connection; the server must run with `useSSL: true`. With `cert`, the server certificate is checked against that PEM file, host name included.

The client emits an `InsecureConnectionWarning` process warning when the connection is not safe on an untrusted network:

| Settings | What happens |
| --- | --- |
| `tls: false` | Plain TCP. The authentication token travels in clear and could be replayed: a warning on each `connect()`. |
| `tls: true`, no `cert` | Encrypted, but the certificate is not checked: a warning. |
| `tls: true`, `cert: "ca.pem"` | Encrypted and checked. No warning. |

Node.js prints process warnings on stderr. To react to them, or to see which ones are emitted, listen for them:

```js
process.on("warning", (warning) => {
  if (warning instanceof zestdb.InsecureConnectionWarning) {
    // ...
  }
});
```

For local development, `node --no-warnings` stops Node.js from printing them.

## Keys and values

```js
await client.set("user:1", { name: "Bob", tags: ["admin"] });
await client.get("user:1");                 // { name: 'Bob', tags: ['admin'] }
await client.get("missing");                // null
await client.get("missing", { default: 0 }); // 0
await client.exists("user:1");              // true
await client.delete("user:1");              // true: the key existed
```

- A key is a non-empty string without whitespace, at most `MaxKeySize` bytes (256 at most). A key with whitespace rejects with a `RangeError` before anything is sent.
- A string value is stored as is. Any other value (object, array, number, boolean, `null`) is stored as JSON.
- On reading, stored text that is valid JSON comes back decoded, and any other text comes back as a string. So `set("n", "42")` then `get("n")` gives `42`, a number.
- `get(key, { raw: true })` returns the stored text exactly, without decoding. Use it when the difference matters: a stored `"null"` otherwise reads as `null`, like a missing key.
- A `Uint8Array` (or a `Buffer`) is stored as is too. A value that is not UTF-8 comes back as a `Buffer`; bytes that are valid UTF-8 come back as a text.
- A value may be empty.

Bytes and empty values need a ZestDB server that has the `take` command. An older one refuses an empty value with `EmptyValueError`, and cannot give back a value that is not UTF-8.

## JSON fields

Read or change one part of a JSON value, without exchanging the rest:

```js
await client.set("user:1", { name: "Bob", address: { city: "Paris" }, tags: ["a"] });

await client.jget("user:1", "/address/city");             // 'Paris'
await client.jset("user:1", "/address/city", "Lyon");     // true: replaced
await client.jset("user:1", "/age", 42);                  // true: added
await client.jset("user:1", "/tags/-", "b");              // true: appended
await client.jincr("user:1", "/visits");                  // 1: a missing field counts as 0
await client.jdel("user:1", "/name");                     // true: deleted
await client.jget("user:1", "/name", { default: "?" });   // '?'
```

- The path is a [JSON Pointer](https://datatracker.ietf.org/doc/html/rfc6901): `/` before each field name or array index. In a name, write `~1` for `/` and `~0` for `~`.
- `jset` only creates the last part of the path. It gives `false` if the key or the parent does not exist, and `jdel` if there is nothing to delete; `jincr` rejects with `KeyNotFoundError` or `PathNotFoundError`.
- Clients that change different fields of a key at the same time lose nothing.
- `NotJsonError` means that the stored value is not JSON.

They need a ZestDB server that has the `jget` command, and `jincr` one that has the `jincr` command.

### Finding keys by a field

`jfind` returns the entries whose JSON holds a value, without reading the others. The server needs an index on that field, declared in its [`JsonIndexes`](https://github.com/ZestDB-HQ/ZestDB/blob/main/docs/configuration.md#json-indexes) with a key prefix and a pointer:

```yaml
JsonIndexes:
  - { prefix: "user:", pointer: /address/city }
  - { prefix: "user:", pointer: /age }
```

```js
const inParis = await client.jfind("user:", "/address/city", "Paris");   // { 'user:1': {...}, 'user:8': {...} }
await client.jfind("user:", "/age", 42, { limit: 100 });                 // the first 100
```

- Give the prefix and the pointer of the index: any other pair rejects with `IndexNotFoundError`.
- A string, a number, a boolean or `null` can be found, not an object nor an array. `"42"` is a text and `42` a number.
- It takes the same options as `getBy`: see [ranges and reverse order](#ranges-and-reverse-order) and [reading page by page](#reading-page-by-page).

## Expiration

```js
await client.set("session:42", "token", { ttl: 3600 });          // expires in one hour
await client.set("report", "...", { ttl: 5 * 60 });
await client.set("promo", "on", { expireAt: new Date("2027-01-01T00:00:00Z") });

await client.ttl("session:42");    // seconds left, rounded up
await client.expire("user:1", 60); // false if the key does not exist
await client.persist("user:1");    // remove the TTL
```

`getex` reads a value and restarts its TTL at once, for a session that lasts as long as it is used. It needs a ZestDB server that has the `getex` command:

```js
await client.getex("session:42", 3600);   // "token", null if the session has expired
```

`ttl()` returns `TTL_PERSISTENT` (-1) for a key without a TTL and `TTL_MISSING` (-2) for a missing key. Durations are whole seconds; absolute dates are milliseconds since the epoch or a `Date`.

## Atomic operations

Each runs under the server shard's lock, so concurrent clients never lose an update.

```js
await client.incr("visits");          // 1: a missing key counts as 0
await client.incr("visits", 10);      // 11
await client.decr("stock:42");

await client.setnx("user:1", "Bob");  // true only if the key was absent

await client.set("balance", "100");
await client.cas("balance", "100", "80");  // true: replaced
await client.cas("balance", "100", "60");  // false: the value is now "80"
```

`cas` compares the stored text byte for byte, so `expected` must be a string or a `Uint8Array`. `incr` and `decr` keep the key's TTL. They take a number or a `bigint` amount and resolve a number, so results beyond `Number.MAX_SAFE_INTEGER` lose precision.

### Checking a value

`check` compares a value without returning it:

```js
await client.check("balance", "80");   // true if the stored text is exactly "80"
await client.check("balance", null);   // true if the key does not exist
```

It only tells what was true when it ran: another client can change the key right after. To write only if a value has not changed, use `cas`, which compares and writes at once, or a [transaction](#transactions). `check` needs a ZestDB server that has the `check` command.

### One-time tokens and queues

`getdel` reads and deletes a key at once, so only one client gets the value. `getset` stores a value and returns the one it replaced:

```js
await client.set("token:8f3a", "user:42", { ttl: 600 });
await client.getdel("token:8f3a");     // 'user:42', for the first client only
await client.getdel("token:8f3a");     // null

await client.getset("config", "v2");   // the previous value, null if there was none
```

Both need a ZestDB server that has the `getdel` command.

`take` does the same for the first keys of a pattern, which makes a queue shared by several workers:

```js
import { Match } from "zestdb-js";

await client.set("job:0001", { photo: "a.png" });

while (true) {
  const jobs = Object.entries(await client.take(Match.PREFIX, "job:", { limit: 10 }));   // up to 10 jobs, 1 without limit
  if (jobs.length === 0) break;                                                          // none left
  for (const [key, job] of jobs) {
    // ...
  }
}
```

- Two workers never get the same job, and an empty answer means that there is none left.
- The jobs come in the byte order of their keys: write the numbers with a fixed width, since `job:10` is before `job:9`.
- `take` needs a ZestDB server that has the `take` command.

A value is gone once `getdel` or `take` has returned it: if the client crashes before using it, or the connection drops before the reply arrives, it is lost. If an `after` trigger of the server fails, `take` rejects with its error, whose `response` holds the entries already deleted.

### Locks

`setnx` with a `ttl` and `deleteIf` make a lock shared by several clients:

```js
import { randomUUID } from "node:crypto";

const me = `worker:${randomUUID()}`;                 // a value no other holder uses
if (await client.setnx("lock:report", me, { ttl: 30 })) {
  try {
    // ...                                           // must take less than 30 s
  } finally {
    await client.deleteIf("lock:report", me);        // only if the lock is still ours
  }
}
```

The lock expires on its own if its holder crashes. Past the TTL another client can take it, and `deleteIf` then gives `false` and leaves it. Both need a ZestDB server that has the `delif` command.

## Pattern commands

`count`, `keys`, `getBy`, `take`, `setBy` and `deleteBy` select keys with a `Match` rule and a pattern (which cannot hold whitespace):

| Match | Selects keys that |
| --- | --- |
| `Match.EXACT` | equal the pattern |
| `Match.PREFIX` | start with the pattern |
| `Match.SUFFIX` | end with the pattern |
| `Match.CONTAINS` | contain the pattern |
| `Match.REGEX` | match the ECMAScript regex, whole key, no back-references |

```js
import { Match } from "zestdb-js";

await client.count();                                       // every live key
await client.count(Match.PREFIX, "user:");
await client.keys(Match.PREFIX, "user:", { limit: 100 });   // the 100 smallest, sorted
await client.keys(null, null, { limit: 10 });               // the 10 smallest keys of all
await client.getBy(Match.PREFIX, "user:");                  // { 'user:1': {...}, 'user:2': {...} }
await client.setBy(Match.SUFFIX, ":status", "paid");        // how many keys changed
await client.deleteBy(Match.REGEX, "^tmp:[0-9]+$");         // how many keys were deleted
```

`Match.EXACT` needs a server that has the `eq` mode (the same versions as `observe`).

### Ranges and reverse order

`keys`, `getBy`, `take` and `jfind` also take `between`, for the keys from one to another (both included, in byte order), and `reverse`, for the last keys first:

```js
await client.getBy(Match.PREFIX, "temp:kitchen:", { reverse: true, limit: 10 });                        // the last 10 values
await client.getBy(null, null, { between: ["temp:kitchen:2026-11-01", "temp:kitchen:2026-11-02"] });   // one day
await client.keys(Match.PREFIX, "log:", { between: ["log:2026-11", "log:2026-12"], reverse: true });   // with a pattern too
```

The upper bound is a key, not a prefix: `log:2026-11-02T08:00` sorts after `log:2026-11-02`. Both options need a ZestDB server that has the `take` command.

### Reading page by page

`keys` and `getBy` return the smallest keys first when they have a `limit`. Give the last key of a page as `after` to get the next one, until a page is empty (with `reverse`, the pages go from the last key to the first):

```js
let after = null;
while (true) {
  const entries = Object.entries(await client.getBy(Match.PREFIX, "user:", { limit: 1000, after }));
  if (entries.length === 0) break;
  for (const [key, value] of entries) {
    // ...
  }
  after = entries.at(-1)[0];
}
```

A key present from the first page to the last is returned exactly once. With `PREFIX` or no pattern, a page only costs the entries it returns; with the other modes, the server also tests the keys in between, so prefer large pages when few of them match.

- JavaScript objects always list keys made only of digits (`"42"`) first, in numeric order, whatever the server's order and `reverse`, so the last key of a `getBy` page is then not the right one. Page such keys with `keys`, which gives an array in the server's order.
- `after` needs a ZestDB server that has the `delif` command: an older one ignores it in `getBy` and would answer the first page forever.
- A reply holds 64 MiB at most. A larger `keys`, `getBy` or `jfind` rejects with `PayloadTooLargeError`: read a large database this way.

## Following changes

`observe()` gives each change of the matching keys as it happens. The loop waits for the next one:

```js
import { EventType, Match } from "zestdb-js";

for await (const event of await client.observe(Match.PREFIX, "sensor:")) {
  if (event.type === EventType.SET) {
    console.log(event.key, "=", event.value); // decoded like get(); { raw: true } for the stored text
  } else {
    console.log(event.key, "deleted");
  }
}
```

`on` chooses the events: `"set"`, `"del"`, `"expire"`, or an array of them. Without it, the loop receives the writes and the deletions, so ask for the keys that reach the end of their TTL with `{ on: ["set", "del", "expire"] }`. The `read` role is enough, and a user limited to a key prefix only receives the changes of its own keys. The commands `expire`, `persist` and `getex` give no event.

Each observer has its own connection, so `client` stays usable inside the loop; it counts in the server's `MaxConnections`. Leaving the loop closes it. To end the loop from elsewhere, keep the observer and call `close()` on it. To follow several patterns on one connection, add them with `await stream.observe(Match.PREFIX, "alarm:")`, even while the loop waits.

If the connection is lost, the loop rejects with `ConnectionError`. The client does not reconnect by itself: observe again with `{ resume: stream.position }`, and the server first sends the changes made meanwhile. The last event received comes again, since the others of its transaction may have been lost.

The server only keeps its last writes in memory. When it no longer has them all, or after its restart or a `restore`, `observe()` rejects with `HistoryLostError`: read the keys again. To keep a copy up to date, start observing before reading the current state:

```js
import { setTimeout as sleep } from "node:timers/promises";

let cache;
let position = null;
while (true) {
  let stream;
  try {
    stream = await client.observe(Match.PREFIX, "config:", { on: Object.values(EventType), resume: position });
    if (!position) cache = new Map(Object.entries(await client.getBy(Match.PREFIX, "config:")));
    position = stream.position;
    for await (const event of stream) {
      if (event.type === EventType.SET) cache.set(event.key, event.value);
      else cache.delete(event.key);
      position = stream.position;
    }
  } catch (err) {
    if (err instanceof zestdb.HistoryLostError) position = null;
    else if (err instanceof zestdb.ConnectionError) await sleep(1000);
    else throw err;
  } finally {
    stream?.close();
  }
}
```

`"expire"`, several events, `resume` and `stream.observe()` need ZestDB 1.0.0 or later. An older server refuses the first three with `InvalidModeError`, and closes the connection on the last.

The server closes the connection when it stops, after a `restore`, when the user is deleted or its password or key prefix changes, on a `clientsKill()`, and when more than 16 MiB of events wait to be read: keep the loop fast.

## Lua functions

`call()` runs a function that a Lua script registered on the server, and decodes its result like `get()`. Each argument is sent as a string; non-string arguments are converted to JSON first.

```js
await client.call("transfer", "alice", "bob", 20);
```

A failing function rejects with `ScriptError`, `TriggerRejectedError` or `ScriptLimitExceededError`, with the Lua message in `.message`. Loading and listing scripts is done through `client.admin` (see [Administration](#administration)).

## Pipelines

A pipeline queues commands and sends them in one frame: one round trip, and one WAL write on the server. It is not a [transaction](#transactions): each command succeeds or fails on its own.

```js
const p = client.pipeline();
p.set("a", "1").incr("a").get("a").setnx("a", "x");
await p.execute();        // [null, 2, 2, false]
```

- Every command method of the client (and of `pipeline.admin`) is available. Arguments are checked when the command is queued, and a bad one throws at once; the method returns the pipeline, so calls chain.
- `execute()` resolves one result per command, converted as the client would. The queue is then empty.
- By default `execute()` rejects with the first error, with every result in its `.results` property. With `client.pipeline({ raiseOnError: false })`, failed commands appear in the list as errors instead.
- `pipeline.length` is the number of queued commands, and `pipeline.reset()` empties the queue. With `using p = client.pipeline()` (Node.js 24), a queue left unexecuted at the end of the block is discarded: nothing is sent.
- The commands that follow 64 MiB of replies are not run, and fail with `PayloadTooLargeError`. Split a pipeline that reads that much.

## Transactions

A transaction applies several writes together, or none of them. Read the values, compute the new ones, then `check` that nobody changed them meanwhile:

```js
import { TransactionConflictError } from "zestdb-js";

async function transfer(client, source, target, amount) {
  while (true) {
    const a = await client.get(source, { raw: true });
    const b = await client.get(target, { raw: true });
    const t = client.transaction().check(source, a).check(target, b);
    t.set(source, Number(a) - amount).set(target, Number(b) + amount);
    try {
      return await t.execute();      // [true, true, null, null]
    } catch (err) {
      if (!(err instanceof TransactionConflictError)) throw err;
      // another client changed one of them: read again
    }
  }
}
```

- It accepts `check` and every command that writes one key: `set`, `setnx`, `cas`, `getset`, `incr`, `decr`, `jset`, `jdel`, `jincr`, `expire`, `expireat`, `persist`, `getex`, `delete`, `getdel` and `deleteIf`. They run in order, and each one sees the changes of the ones before it.
- A `setnx`, a `cas` or a `deleteIf` that is refused stops the transaction with `TransactionConflictError`, like a `check`. A `jset`, a `jdel` or a `jincr` of a missing key stops it with `KeyNotFoundError`. The other commands accept a missing key.
- `check` compares the stored text: read it with `{ raw: true }`. `check(key, null)`, which is also what `get` gives for a missing key, requires that the key does not exist.
- `execute()` resolves one result per command, converted as the client would. If it rejects with a server error, nothing was applied, except with `WalWriteFailedError`; the error's `command` is the one that stopped the transaction.
- Nothing is locked between your reads and `execute()`, so a client that crashes blocks nobody. If many clients change the same key, they retry often: for a counter, use `incr`, alone or in the transaction, instead of a `check` and a `set`.
- A transaction counts for as many commands as it holds in the user's rate limit: one with more commands than the user's `burst` is always refused.

It needs a ZestDB server that has the `multi` command. One that does not have `take` only accepts `check`, `set`, `getset`, `delete` and `getdel`, and refuses the others with `UnknownCommandError`.

## Administration

Commands that need the `admin` role live under `client.admin`. They share the client's connection; a user without the role gets `PermissionDeniedError` on the first call.

```js
import { readFile } from "node:fs/promises";
import { ConfigParam, Role } from "zestdb-js";

const admin = client.admin;

await admin.userAdd("carol", "n3w-pass", Role.READ);
await admin.userRole("carol", Role.WRITE);
await admin.userPrefix("carol", "shop:");  // only the keys that start with shop:, null for every key
await admin.users();                     // [{ name: 'bob', role: 'admin', keyPrefix: null }, ...]

for (const c of await admin.clients()) {  // { id: 42, user: 'bob', ip: '10.0.0.8', port: 40022, kind: 'client', age: 12 }
  if (c.user === "bob" && c.age > 86400) {
    await admin.clientsKill(c.id);       // true: closed
  }
}

for (const c of await admin.slowlog()) { // the latest slow commands, the newest first
  console.log(`${c.ms} ms  ${c.user}  ${c.command}`);
}

await admin.scriptLoad("bank", await readFile("bank.lua", "utf8"));
await admin.scripts();                   // { scripts: ['bank'], functions: [...], triggers: [...] }

await admin.setConfig(ConfigParam.CACHE_SIZE, 500);
await admin.getConfig();

await admin.save();
await admin.listSaves();                 // archive names, oldest first
```

`userAdd` and `userPasswd` send the password inside the command, so they warn when the connection has no TLS. `restore()` replaces the whole database with an archive: everything written since that archive is lost.

`clients()` lists the open connections, and `clientsKill()` closes one at once. The client may connect again: to keep someone out, change the password or delete the user, which also closes their connections. Both need a ZestDB server that has the `clients` command.

`slowlog()` lists the commands that took at least the server's `SlowLogThreshold` (100 ms by default), and `slowlogClear()` empties the list. They need a server that has the `slowlog` command.

## Errors

Every non-zero return code rejects with a subclass of `ZestError`, grouped in families by the hundreds of the code. Catch broadly or precisely:

```js
try {
  await client.incr("name");
} catch (err) {
  if (err instanceof zestdb.NotAnIntegerError) {
    // 205: the value is not an integer
  } else if (err instanceof zestdb.DataError) {
    // any other 2xx error
  } else if (err instanceof zestdb.ZestError) {
    console.log(err.code, err.command, err.message);
  } else {
    throw err;
  }
}
```

| Family | Codes | Examples |
| --- | --- | --- |
| `RequestError` | 1xx | `InvalidRegexError`, `PayloadTooLargeError` |
| `DataError` | 2xx | `KeyNotFoundError`, `ValueTooLargeError` |
| `AccessError` | 3xx | `AuthenticationError`, `PermissionDeniedError`, `RateLimitedError` |
| `ConfigError` | 4xx | `UnknownConfigParamError` |
| `ServerError` | 5xx | `WriteFailedError`, `ArchiveFailedError` |
| `ScriptingError` | 6xx | `ScriptError`, `FunctionNotFoundError` |

The full list, one error class per code, is in the [API reference](api.md#server-return-codes). A few codes are turned into return values instead of errors: a missing key gives `null` (or `default`) for `get`, `jget`, `getdel`, `getex` and `getset`, and `false` for `delete`, `deleteIf`, `jset`, `jdel`, `expire`, `expireat` and `persist`; a refused `setnx`, `cas` or `deleteIf`, or a `check` that does not match, gives `false`, and so does `clientsKill` for a connection that is not open.

`err.message` holds the Lua error message for codes 600, 603 and 604, and is empty otherwise. `String(err)` and the stack trace show the code, that message and the command, for logs.

Network failures reject with `ConnectionError`, with the subclasses `TLSError` and `TimeoutError`. `err.retryable` is `true` for these and for `RateLimitedError`.

Invalid arguments are caught before anything is sent: a wrong type gives a `TypeError`, a wrong value (a key with whitespace, a negative TTL, an unknown `Match`) a `RangeError`.

To send a command the client does not cover yet, `client.executeCommand("...")` resolves the raw `Reply` without rejecting on its code.

## Connections and concurrency

- A `Client` holds one TCP connection. Calls made at the same time, for example with `Promise.all`, are sent one after the other, in call order. To run commands in parallel, open several clients.
- `timeout` (5 s by default) bounds the wait for each reply; `connectTimeout` bounds the connection, TLS handshake and authentication. Both are in seconds; `null` waits forever.
- The server closes idle connections after its `IdleTimeout` (300 s by default). With `retryOnDisconnect: true` (the default), the client notices this before sending and reconnects. A request is never sent twice: if the connection drops after a request left, the client rejects with `ConnectionError` instead of replaying it, since replaying an `incr` would count it twice.
- An open client keeps the Node.js process running. Close it when you are done.

## Replication

Replication is set up in the server's `config.yaml`, not through the client. The client exposes its state:

```js
const info = await client.info();
info.replication;          // { role: 'primary', nextSeq: 1500, historyId: '...', replicas: 1, ... }

await zestdb.replicationLag(primaryClient, replicaClient);   // writes the replica still has to apply
```

`client.admin.userAdd("repl", "...", Role.REPLICA)` creates the user a replica authenticates with. A write, `call` or `restore` sent to a replica rejects with `ReplicaReadOnlyError`.

## Coming from zestdb-py

The two clients have the same commands, errors and behavior. What changes follows JavaScript conventions:

| zestdb-py | zestdb-js |
| --- | --- |
| `client.get_by(...)`, `e.affected_rows` | `client.getBy(...)`, `e.affectedRows` (camelCase everywhere) |
| `client.set("k", "v", ttl=60)` | `await client.set("k", "v", { ttl: 60 })` |
| `None` | `null` |
| `ttl=datetime.timedelta(minutes=5)` | `{ ttl: 300 }`: whole seconds only |
| `expire_at=datetime(..., tzinfo=UTC)` | `{ expireAt: new Date(...) }` or milliseconds |
| `ValueError` | `RangeError` |
| `bytes` | `Uint8Array` to write, `Buffer` when read |
| `client.get_by(between=("a", "b"))` | `client.getBy(null, null, { between: ["a", "b"] })` |
| `with zestdb.connect(...) as client:` | `await using client = await zestdb.connect(...)` |
| `with client.observe(...) as stream:` then `for event in stream:` | `for await (const event of await client.observe(...))` |
| `len(pipeline)` | `pipeline.length` |
| `warnings.filterwarnings(...)` | `process.on("warning", ...)` or `node --no-warnings` |
| `zestdb.__version__` | `zestdb.version` |
| A client shared between threads | Concurrent calls on one client run in call order |
