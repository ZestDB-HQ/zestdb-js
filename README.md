# zestdb-js

[![CI/CD](https://github.com/ZestDB-HQ/zestdb-js/actions/workflows/ci.yml/badge.svg)](https://github.com/ZestDB-HQ/zestdb-js/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/zestdb-js)](https://www.npmjs.com/package/zestdb-js)

Official JavaScript client for ZestDB.

> **Status:** under development. The client API is not stable yet.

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
  if (!(await client.setnx("lock:job", "me", { ttl: 30 }))) {
    console.log("already taken");
  }

  const users = await client.getBy(Match.PREFIX, "user:", { limit: 100 });
  const jobs = await client.take(Match.PREFIX, "job:", { limit: 10 }); // read and delete: a shared queue

  // Several commands in one round trip
  const p = client.pipeline();
  p.set("a", "1").incr("a").get("a");
  console.log(await p.execute()); // [null, 2, 2]
} finally {
  await client.close();
}
```

Follow the changes of some keys as they happen:

```js
for await (const event of await client.observe(Match.PREFIX, "user:")) {
  console.log(event.type, event.key, event.value);
}
```

Admin commands (users, connections, slow commands, scripts, configuration, archives) live under `client.admin`. Every non-zero return code rejects with a typed error extending `ZestError`, such as `AuthenticationError` or `KeyExistsError`.

Use `tls: true` outside a trusted network, with `cert: "ca.pem"` to check the server certificate. Without TLS, or without `cert`, the client emits an `InsecureConnectionWarning` process warning.

On Node.js 24, `await using client = await zestdb.connect(...)` closes the connection at the end of the block, like Python's `with`.

## Documentation

- [Guide](https://zestdb-hq.github.io/zestdb-js/guide/): connecting, values, JSON fields, expiration, pattern commands, following changes, pipelines, transactions, administration, errors, and what changes [coming from zestdb-py](https://zestdb-hq.github.io/zestdb-js/guide/#coming-from-zestdb-py).
- [API reference](https://zestdb-hq.github.io/zestdb-js/api/): every function, class, enum, error and constant of the package.

## Development

```bash
git clone https://github.com/ZestDB-HQ/zestdb-js.git
cd zestdb-js
npm install
npm test
npm run typecheck
npm run build
```

The pages of `docs/` are published on <https://zestdb-hq.github.io/zestdb-js/> from `main`. To preview them on <http://localhost:8000>:

```bash
pip install -r requirements-docs.txt
zensical serve
```

A list needs an empty line before it, or the site shows it as plain text.

## Releasing

The GitHub Actions pipeline ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) type-checks, tests and packs the package with `npm pack` on every push and pull request. Pushing a `vX.Y.Z` tag publishes the package to npm with `npm publish`:

```bash
npm version patch   # updates package.json, commits and creates the vX.Y.Z tag
git push --follow-tags
```

Publishing uses npm [Trusted Publishing](https://docs.npmjs.com/trusted-publishers): no token is stored in the repository.

## License

[MIT](https://github.com/ZestDB-HQ/zestdb-js/blob/main/LICENSE)
