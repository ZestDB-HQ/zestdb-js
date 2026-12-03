import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as net from "node:net";
import { after, before, test } from "node:test";
import * as tls from "node:tls";
import { fileURLToPath } from "node:url";
import * as zestdb from "../src/index.ts";
import { FakeServer, PASSWORD, USER } from "./fake-server.ts";

// Self-signed certificate for "localhost", for tests only
const CERT = fileURLToPath(new URL("fixtures/cert.pem", import.meta.url));
const fixture = (name: string): Buffer => readFileSync(new URL(`fixtures/${name}`, import.meta.url));

let fake: FakeServer;
let proxy: tls.Server;
const sockets = new Set<net.Socket>();
let options: zestdb.ConnectOptions;

before(async () => {
  fake = await FakeServer.start();
  // Terminates TLS and forwards to the fake server, like a server started with useSSL: true
  proxy = tls.createServer({ key: fixture("key.pem"), cert: fixture("cert.pem") }, (socket) => {
    const upstream = net.connect(fake.port, "127.0.0.1");
    for (const s of [socket, upstream]) {
      sockets.add(s);
      s.on("error", () => {});
    }
    socket.pipe(upstream).pipe(socket);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  options = { port: (proxy.address() as net.AddressInfo).port, username: USER, password: PASSWORD, tls: true };
});

after(async () => {
  for (const s of sockets) s.destroy();
  await new Promise((resolve) => proxy.close(resolve));
  await fake.close();
});

test("TLS without cert connects without checking the certificate", async () => {
  const client = await zestdb.connect("127.0.0.1", options);
  assert.ok(client.tls);
  await client.set("k", "v");
  assert.equal(await client.get("k"), "v");
  await client.close();
});

test("TLS with cert checks the certificate and the host name", async () => {
  const client = await zestdb.connect("localhost", { ...options, cert: CERT });
  assert.equal(await client.get("absent"), null);
  await client.close();
  // The certificate names localhost, not 127.0.0.1
  await assert.rejects(zestdb.connect("127.0.0.1", { ...options, cert: CERT }), zestdb.TLSError);
});

test("TLS against a server without TLS times out", async () => {
  await assert.rejects(
    zestdb.connect("127.0.0.1", { ...options, port: fake.port, connectTimeout: 0.5 }),
    zestdb.TimeoutError,
  );
});
