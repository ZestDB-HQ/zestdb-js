# zestdb-js

Official JavaScript client for [ZestDB](https://zestdb-hq.github.io/ZestDB/), a sharded key-value store with Lua scripting and replication.

```bash
npm install zestdb-js
```

```js
import { connect, Match } from "zestdb-js";

const client = await connect("localhost", { username: "bob", password: "s3cret" });
await client.set("user:1", { name: "Bob" }, { ttl: 3600 });
console.log(await client.get("user:1")); // { name: 'Bob' }
console.log(await client.getBy(Match.PREFIX, "user:", { limit: 100 }));
await client.close();
```

| Page | Content |
| --- | --- |
| [Guide](guide.md) | Connecting, values, JSON fields, expiration, pattern commands, following changes, pipelines, transactions, administration, errors |
| [API reference](api.md) | Every function, class, enum, error and constant of the package |
