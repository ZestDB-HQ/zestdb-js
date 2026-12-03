# zestdb-js

[![CI/CD](https://github.com/ZestDB-HQ/zestdb-js/actions/workflows/ci.yml/badge.svg)](https://github.com/ZestDB-HQ/zestdb-js/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/zestdb-js)](https://www.npmjs.com/package/zestdb-js)

Official JavaScript client for ZestDB.

> **Status:** under development. The client API is not stable yet.

The API follows the Python client, [zestdb-py](https://github.com/ZestDB-HQ/zestdb-py): same commands, options, errors and behavior. Names use JavaScript casing (`get_by` becomes `getBy`, `affected_rows` becomes `affectedRows`), keyword arguments become an options object, and every network call returns a `Promise`.

For everything about the ZestDB server itself, see the [ZestDB documentation](https://github.com/ZestDB-HQ/ZestDB/tree/main/docs).

## Requirements

- Node.js 22.18 or later
- A reachable ZestDB server

## Installation

```bash
npm install zestdb-js
```

## Usage

```js
import * as zestdb from "zestdb-js";
import { Match } from "zestdb-js";

const client = await zestdb.connect("localhost", { username: "bob", password: "s3cret" });
try {
  await client.set("user:1", { name: "Bob" }); // non-string values are stored as JSON
  await client.set("session:42", "token", { ttl: 3600 });
  console.log(await client.get("user:1")); // { name: 'Bob' }
  console.log(await client.get("absent", { default: "?" })); // '?'

  await client.incr("visits");
  if (!(await client.setnx("lock:job", "me"))) {
    console.log("already taken");
  }

  const users = await client.getBy(Match.PREFIX, "user:", { limit: 100 });

  // Several commands in one round trip
  const p = client.pipeline();
  p.set("a", "1").incr("a").get("a");
  console.log(await p.execute()); // [null, 2, 2]
} finally {
  await client.close();
}
```

Admin commands (users, scripts, configuration, archives) live under `client.admin`. Every non-zero return code rejects with a typed error extending `ZestError`, such as `AuthenticationError` or `KeyExistsError`.

Use `tls: true` outside a trusted network, with `cert: "ca.pem"` to check the server certificate. Without TLS, or without `cert`, the client emits an `InsecureConnectionWarning` process warning.

On Node.js 24, `await using client = await zestdb.connect(...)` closes the connection at the end of the block, like Python's `with`.

### Differences from zestdb-py

The commands and their behavior are the same; only what has no JavaScript equivalent changes:

- Python's `None` is `null`. Durations (`ttl`, `expire()`) are whole seconds; there is no `timedelta`. Timestamps are milliseconds or a `Date`.
- Python's `ValueError` is a `RangeError`, its `TypeError` is a `TypeError`. A `Client` method rejects with them; a `Pipeline` method throws them when you queue the command.
- `ZestError.message` holds the Lua error message, as in Python. `toString()` and the stack trace show the code and the command.
- `timeout` and `connectTimeout` are in seconds, like in Python. `len(pipeline)` is `pipeline.length`. `__version__` is `version`.
- Commands sent from concurrent calls run one after the other on the connection, in call order.

## Documentation

Until this package has its own, the zestdb-py [guide](https://github.com/ZestDB-HQ/zestdb-py/blob/main/docs/guide.md) and [API reference](https://github.com/ZestDB-HQ/zestdb-py/blob/main/docs/api.md) describe the same API.

## Development

```bash
git clone https://github.com/ZestDB-HQ/zestdb-js.git
cd zestdb-js
npm install
npm test
npm run typecheck
npm run build
```

## Releasing

The GitHub Actions pipeline ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) type-checks, tests and packs the package with `npm pack` on every push and pull request. Pushing a `vX.Y.Z` tag publishes the package to npm with `npm publish`:

```bash
npm version patch   # updates package.json, commits and creates the vX.Y.Z tag
git push --follow-tags
```

Publishing uses npm [Trusted Publishing](https://docs.npmjs.com/trusted-publishers): no token is stored in the repository.

## License

See the repository's `LICENSE` file.
