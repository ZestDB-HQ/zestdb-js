import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import * as zestdb from "../src/index.ts";
import { buildFrame, decodeValue, encodeValue, parseEvent, parseReplies } from "../src/protocol.ts";
import { FakeServer, PASSWORD, USER, reply } from "./fake-server.ts";

// --- protocol ------------------------------------------------------------------------------------

describe("protocol", () => {
  test("frame layout", () => {
    assert.deepEqual(buildFrame(["get a"]), Buffer.from("\x00\x00\x00\x09\x00\x00\x00\x05get a", "latin1"));
  });

  test("quote escapes backslash and quote", () => {
    assert.equal(zestdb.quote('a "b" \\c'), '"a \\"b\\" \\\\c"');
  });

  test("token is sha256 of username and password", () => {
    assert.equal(zestdb.token("bob", "bob"), createHash("sha256").update("bobbob").digest("hex"));
  });

  test("values that are not UTF-8", () => {
    const bytes = Buffer.from([0xff, 0x22, 0x61, 0xc3, 0xa9, 0x00]);
    const command = `set é😀 ${zestdb.quote(encodeValue(bytes))}`;
    const sent = Buffer.concat([Buffer.from('set é😀 "'), Buffer.from([0xff, 0x5c, 0x22, 0x61, 0xc3, 0xa9, 0x00, 0x22])]);
    assert.deepEqual(buildFrame([command]).subarray(8), sent);
    const [r] = parseReplies(Buffer.from('{"affectedRows":1,"code":0,"response":"/yJhw6kA","encoding":"base64"}\n'), 1)!;
    assert.deepEqual(r!.response, bytes);
    const line = Buffer.from('{"event":"set","key":"k","value":{"base64":"/yJhw6kA"},"seq":1}');
    assert.deepEqual(parseEvent(line, false).value, bytes);
    assert.deepEqual(parseEvent(line, true).value, bytes);
  });

  test("parseReplies waits for every reply", () => {
    const first = reply(0, "a", 1);
    assert.equal(parseReplies(Buffer.from(first + "\r\n\r\n"), 2), null);
    const replies = parseReplies(Buffer.from(first + "\r\n\r\n" + reply(200) + "\n"), 2);
    assert.deepEqual(
      replies?.map((r) => r.code),
      [0, 200],
    );
  });

  test("parseReplies does not split inside embedded JSON", () => {
    // An embedded JSON value may hold "}\n" and "\r\n\r\n"; splitting on separators would break it
    const tricky = '{"a": "x",\r\n\r\n "b": {}\n}';
    const replies = parseReplies(Buffer.from(reply(0, tricky, 1) + "\r\n\r\n" + reply(0, "ok", 1) + "\n"), 2)!;
    assert.deepEqual(replies[0]!.response, { a: "x", b: {} });
    assert.equal(replies[0]!.rawResponse, tricky);
    assert.equal(replies[1]!.response, "ok");
  });

  test("parseReplies handles braces inside strings", () => {
    const replies = parseReplies(Buffer.from(reply(0, 'a "}" \\ {', 1) + "\n"), 1)!;
    assert.equal(replies[0]!.response, 'a "}" \\ {');
  });

  test("parseReplies rejects extra replies", () => {
    assert.throws(() => parseReplies(Buffer.from(reply() + "\n" + reply() + "\n"), 1), zestdb.ProtocolError);
  });

  test("decodeValue decodes valid JSON only", () => {
    const decoded: [string, unknown][] = [
      ["42", 42],
      [" -1.5e3\n", -1500],
      ["true", true],
      ["null", null],
      ['"a"', "a"],
      ['\t{"a": [1]}', { a: [1] }],
    ];
    for (const [text, value] of decoded) assert.deepEqual(decodeValue(text), value);
    // Dates, ids and words that start like JSON, and malformed JSON
    const kept = "v_1|2026-12-22|3f2a|01|1.|-|1 2|true story|{a}|[1|NaN|-Infinity|[NaN]".split("|");
    for (const text of [...kept, "", " ", "\ufeff1", "\u0661"]) assert.equal(decodeValue(text), text);
  });
});

// --- errors --------------------------------------------------------------------------------------

describe("errors", () => {
  test("error classes", () => {
    assert.equal(zestdb.errorForCode(207), zestdb.KeyExistsError);
    assert.equal(zestdb.errorForCode(299), zestdb.DataError); // unknown code: its family
    assert.equal(zestdb.errorForCode(999), zestdb.ZestError);
    const timeout = new zestdb.TimeoutError("x");
    assert.ok(timeout instanceof zestdb.ConnectionError && timeout instanceof Error);
    assert.ok(timeout.retryable && !new zestdb.KeyExistsError().retryable);
  });

  test("message holds the Lua message; toString and stack describe the error", () => {
    const err = new zestdb.NotAnIntegerError("", { code: 205, command: "incr text 1" });
    assert.equal(err.message, "");
    assert.equal(err.name, "NotAnIntegerError");
    assert.equal(String(err), "NotAnIntegerError: code 205, command: incr text 1");
    assert.ok(err.stack!.startsWith("NotAnIntegerError: code 205, command: incr text 1"));
  });
});

// --- client against the fake server --------------------------------------------------------------

let server: FakeServer;
let client: zestdb.Client;

function open(options: Partial<zestdb.ConnectOptions> = {}): Promise<zestdb.Client> {
  return zestdb.connect("127.0.0.1", { port: server.port, username: USER, password: PASSWORD, ...options });
}

beforeEach(async () => {
  server = await FakeServer.start();
  client = await open();
});

afterEach(async () => {
  await client.close();
  await server.close();
});

describe("client", () => {
  test("connect warns without TLS", async () => {
    const warnings: Error[] = [];
    const listener = (w: Error): number => warnings.push(w);
    process.on("warning", listener);
    try {
      await (await open()).close();
      await sleep(0); // warnings are emitted on the next tick
    } finally {
      process.off("warning", listener);
    }
    assert.ok(warnings.some((w) => w instanceof zestdb.InsecureConnectionWarning));
  });

  test("wrong password rejects with AuthenticationError", async () => {
    await assert.rejects(open({ password: "wrong" }), (err: zestdb.ZestError) => {
      assert.ok(err instanceof zestdb.AuthenticationError);
      assert.equal(err.code, 300);
      return true;
    });
  });

  test("connection refused rejects with ConnectionError", async () => {
    await assert.rejects(
      zestdb.connect("127.0.0.1", { port: 1, username: USER, password: PASSWORD, connectTimeout: 1 }),
      zestdb.ConnectionError,
    );
  });

  test("invalid connect arguments", async () => {
    await assert.rejects(open({ username: "bad.name" }), RangeError);
    await assert.rejects(open({ port: 70000 }), RangeError);
  });

  test("values round trip", async () => {
    const text = 'a "quoted" \\ value with spaces';
    await client.set("k", text);
    assert.equal(await client.get("k"), text);
    await client.set("user:1", { name: "Bob", tags: [1, 2] });
    assert.deepEqual(await client.get("user:1"), { name: "Bob", tags: [1, 2] });
    await client.set("n", "42");
    assert.equal(await client.get("n"), 42); // stored text that is JSON comes back decoded
    assert.equal(await client.get("n", { raw: true }), "42");
  });

  test("raw returns the exact stored text", async () => {
    await client.set("doc", '{ "a" :  1 }');
    assert.deepEqual(await client.get("doc"), { a: 1 });
    assert.equal(await client.get("doc", { raw: true }), '{ "a" :  1 }');
  });

  test("missing key", async () => {
    assert.equal(await client.get("absent"), null);
    assert.equal(await client.get("absent", { default: "?" }), "?");
    assert.equal(await client.delete("absent"), false);
    assert.equal(await client.exists("absent"), false);
  });

  test("atomic commands", async () => {
    assert.equal(await client.setnx("lock", "me"), true);
    assert.equal(await client.setnx("lock", "you"), false);
    await client.set("balance", "100");
    assert.equal(await client.cas("balance", "100", "80"), true);
    assert.equal(await client.cas("balance", "100", "60"), false);
    assert.equal(await client.incr("visits"), 1);
    assert.equal(await client.incr("visits", 5), 6);
    assert.equal(await client.decr("visits"), 5);
    await assert.rejects(client.cas("balance", 80 as unknown as string, "1"), TypeError);
  });

  test("deleteIf", async () => {
    await client.set("lock", 'me "1"');
    assert.equal(await client.deleteIf("lock", "you"), false);
    assert.equal(await client.deleteIf("lock", 'me "1"'), true);
    assert.equal(await client.deleteIf("lock", 'me "1"'), false);
    await assert.rejects(client.deleteIf("lock", 1 as unknown as string), TypeError);
  });

  test("admin key prefix", async () => {
    assert.deepEqual(await client.admin.users(), [
      { name: "a", role: "admin", keyPrefix: null },
      { name: "b", role: "read", keyPrefix: "p:" },
    ]);
    await client.admin.userAdd("c", "pw", zestdb.Role.WRITE, { keyPrefix: "p:" });
    await client.admin.userPrefix("c", "q:");
    await client.admin.userPrefix("c", null);
    assert.deepEqual(server.commands.slice(-3), ['user add c "pw" write p:', "user prefix c q:", "user prefix c"]);
    await assert.rejects(client.admin.userPrefix("c", ""), RangeError);
  });

  test("admin.slowlog", async () => {
    const [first, second] = await client.admin.slowlog();
    const time = new Date(Date.UTC(2026, 11, 21, 9, 20, 11, 904));
    assert.deepEqual(first, { time, user: "bob", ip: "10.0.0.9", command: "keys", code: 0, ms: 412.7 });
    assert.equal(second!.ip, null);
    assert.equal(second!.code, zestdb.ReturnCode.ARCHIVE_FAILED);
    assert.equal(await client.admin.slowlogClear(), 2);
  });

  test("admin.clients", async () => {
    const [bob, unknown] = await client.admin.clients();
    assert.deepEqual(bob, { age: 7, id: 3, ip: "10.0.0.8", kind: zestdb.ClientKind.CLIENT, port: 4242, user: "bob" });
    assert.equal(unknown!.user, null);
    assert.equal(await client.admin.clientsKill(bob!.id), true);
    assert.equal(await client.admin.clientsKill(5), false);
    await assert.rejects(client.admin.clientsKill("3" as unknown as number), TypeError);
  });

  test("check", async () => {
    assert.equal(await client.check("k", null), true);
    assert.equal(await client.check("k", "v"), false);
    await client.set("k", "absent");
    assert.equal(await client.check("k", "absent"), true);
    assert.equal(await client.check("k", "v"), false);
    assert.equal(await client.check("k", null), false);
    assert.equal(server.commands[0], "check k absent");
    assert.deepEqual(await client.pipeline().check("k", "absent").check("k", null).execute(), [true, false]);
    await assert.rejects(client.check("k", undefined as unknown as string), TypeError);
  });

  test("JSON fields", async () => {
    assert.equal(await client.jget("u", "/a", { default: "?" }), "?");
    assert.equal(await client.jset("u", "/a", 1), false);
    assert.equal(await client.jdel("u", "/a"), false);
    await client.set("u", { n: 1, o: { x: [1] } });
    assert.equal(await client.jget("u", "/n"), 1);
    assert.deepEqual(await client.jget("u", "/o"), { x: [1] });
    assert.equal(await client.jget("u", "/none"), null);
    assert.equal(await client.jset("u", "/first name", 'B"ob'), true);
    assert.equal(server.commands.at(-1), 'jset u "/first name" "\\"B\\\\\\"ob\\""');
    assert.equal(await client.jget("u", "/first name"), 'B"ob');
    assert.equal(await client.jget("u", "/first name", { raw: true }), '"B\\"ob"');
    assert.equal(await client.jset("u", "/n", "42"), true);
    assert.equal(await client.jget("u", "/n"), "42");
    assert.equal(await client.jdel("u", "/n"), true);
    assert.equal(await client.jdel("u", "/n"), false);
    const p = client.pipeline().jset("u", "/b", null).jget("u", "/b", { raw: true }).jdel("u", "/b");
    assert.deepEqual(await p.execute(), [true, "null", true]);
    await assert.rejects(client.jget("u", "n"), zestdb.InvalidPointerError);
    await assert.rejects(client.jset("u", "/n", undefined as unknown as string), TypeError);
  });

  test("getdel and getset", async () => {
    assert.equal(await client.getset("k", { a: 1 }), null);
    assert.deepEqual(await client.getset("k", { a: 2 }, { default: "?" }), { a: 1 });
    assert.equal(await client.getset("k", 3, { raw: true }), '{"a":2}');
    assert.equal(await client.getdel("k"), 3);
    assert.equal(await client.getdel("k"), null);
    assert.equal(await client.getdel("k", { default: "?" }), "?");
    assert.equal(await client.getset("k", "v", { default: "?" }), "?");
    const p = client.pipeline().getset("k", "7").getdel("k", { raw: true }).getdel("k");
    assert.deepEqual(await p.execute(), ["v", "7", null]);
  });

  test("page and lock options build the right command", async () => {
    const { PREFIX } = zestdb.Match;
    await client.setnx("lock", "me", { ttl: 2 });
    await client.getBy(PREFIX, "user:", { limit: 2, after: "user:1" });
    const p = client.pipeline({ raiseOnError: false });
    await p.keys(null, null, { limit: 2, after: "b" }).keys(PREFIX, "a", { after: "b" }).execute();
    assert.deepEqual(server.commands, [
      'setnx lock "me" ex 2',
      "getby sw user: lim 2 after user:1",
      "keys lim 2 after b",
      "keys sw a after b",
    ]);
    await assert.rejects(client.keys(null, null, { after: "" }), RangeError);
    await assert.rejects(client.keys(null, null, { after: "a b" }), RangeError);
    await assert.rejects(client.setnx("lock", "me", { ttl: 0 }), RangeError);
  });

  test("take and jfind", async () => {
    const { PREFIX } = zestdb.Match;
    server.handle = () => reply(0, '[{"job:2":"b"},{"job:1":"{\\"n\\":1}"},{"job:0":{"base64":"/wA="}}]', 3);
    const entries = { "job:2": "b", "job:1": { n: 1 }, "job:0": Buffer.from([0xff, 0]) };
    const taken = await client.take(PREFIX, "job:");
    assert.deepEqual(taken, entries);
    assert.deepEqual(Object.keys(taken), Object.keys(entries));
    assert.deepEqual(await client.jfind("job:", "/first name", 'B"ob'), entries);
    await client.take(null, null, { limit: 3, after: "c", between: ["a", "z"], reverse: true });
    await client.jfind("job:", "/n", 1, { limit: 2, after: "job:1", reverse: true });
    await client.getBy(null, null, { between: ["a", "b"] });
    await client.keys(PREFIX, "a", { between: ["a", "b"], reverse: true });
    assert.deepEqual(server.commands, [
      "take sw job: lim 1",
      'jfind job: "/first name" "\\"B\\\\\\"ob\\""',
      "take between a z lim 3 after c rev",
      'jfind job: "/n" "1" lim 2 after job:1 rev',
      "getby between a b",
      "keys sw a between a b rev",
    ]);
    await assert.rejects(client.keys(null, null, { between: ["a", "b c"] }), RangeError);
    await assert.rejects(client.take(PREFIX, "job:", { limit: 0 }), RangeError);
  });

  test("take gives the entries when a trigger fails", async () => {
    server.handle = () => reply(600, '[{"job:1":"a"}]', 1);
    await assert.rejects(client.take(zestdb.Match.PREFIX, "job:"), (err: zestdb.ZestError) => {
      assert.ok(err instanceof zestdb.ScriptError);
      assert.deepEqual(err.response, [{ "job:1": "a" }]);
      return true;
    });
  });

  test("getex and jincr", async () => {
    const answers = [reply(0, "7", 1), reply(200), reply(0, "3", 1), reply(213)];
    server.handle = () => answers.shift()!;
    assert.equal(await client.getex("s", 60, { raw: true }), "7");
    assert.equal(await client.getex("s", 60, { default: "?" }), "?");
    assert.equal(await client.jincr("u", "/visits"), 3);
    await assert.rejects(client.jincr("u", "/a/b", -5), zestdb.PathNotFoundError);
    assert.deepEqual(server.commands, ["getex s 60", "getex s 60", 'jincr u "/visits" 1', 'jincr u "/a/b" -5']);
    assert.equal(zestdb.errorForCode(215), zestdb.IndexNotFoundError);
  });

  test("TTL forms build the right command", async () => {
    await client.set("a", "1", { ttl: 2 });
    const when = new Date(Date.UTC(2030, 0, 1));
    await client.set("b", "1", { expireAt: when });
    assert.deepEqual(server.commands.slice(-2), ['setex a 2 "1"', `setexat b ${when.getTime()} "1"`]);
    await assert.rejects(client.set("c", "1", { ttl: 5, expireAt: when }), RangeError);
    await assert.rejects(client.set("c", "1", { ttl: 1.5 }), TypeError);
  });

  test("getBy returns an object", async () => {
    await client.set("user:1", "a");
    await client.set("user:2", "b");
    await client.set("other", "c");
    assert.deepEqual(await client.getBy(zestdb.Match.PREFIX, "user:"), { "user:1": "a", "user:2": "b" });
  });

  test("errors are typed", async () => {
    await client.set("text", "hello");
    await assert.rejects(client.incr("text"), (err: zestdb.ZestError) => {
      assert.ok(err instanceof zestdb.NotAnIntegerError);
      assert.equal(err.code, 205);
      assert.equal(err.command, "incr text 1");
      return true;
    });
    await assert.rejects(client.call("f", true, { a: 1 }), (err: zestdb.ZestError) => {
      assert.ok(err instanceof zestdb.ScriptError);
      assert.equal(err.message, "lib.lua:3: JSON expected");
      return true;
    });
  });

  test("call arguments are converted like values", async () => {
    await assert.rejects(client.call("transfer", "alice", 20, true), zestdb.ScriptError);
    assert.equal(server.commands.at(-1), 'call transfer "alice" "20" "true"');
  });

  test("arguments are checked before sending", async () => {
    await assert.rejects(client.get("a key"), RangeError);
    await assert.rejects(client.count(zestdb.Match.PREFIX), RangeError);
    await assert.rejects(client.keys("xx", "a"), RangeError);
    await assert.rejects(client.admin.userAdd("bad.name", "pw"), RangeError);
    await assert.rejects(client.set("k", undefined as unknown as string), TypeError);
    assert.deepEqual(server.commands, []);
  });

  test("executeCommand never rejects on a code", async () => {
    const r = await client.executeCommand("get absent");
    assert.equal(r.code, zestdb.ReturnCode.KEY_NOT_FOUND);
    assert.equal(r.ok, false);
  });

  test("concurrent commands run in call order", async () => {
    const results = await Promise.all([client.set("a", "1"), client.incr("a"), client.incr("a"), client.get("a")]);
    assert.deepEqual(results, [null, 2, 3, 3]);
  });
});

// --- transaction ---------------------------------------------------------------------------------

describe("transaction", () => {
  test("is applied together", async () => {
    await client.set("alice", "100");
    await client.set("job", '{"id":  1}');
    const t = client.transaction().check("alice", "100").check("bob", null);
    t.set("alice", 80).set("bob", { a: 1 }, { ttl: 60 }).getset("alice", "70");
    t.getdel("job", { raw: true }).getdel("job", { default: "?" }).delete("nothing");
    assert.equal(t.length, 8);
    assert.deepEqual(await t.execute(), [true, true, null, null, 80, '{"id":  1}', "?", false]);
    assert.equal(t.length, 0);
    assert.deepEqual(await t.execute(), []);
    assert.deepEqual(server.commands.at(-1)!.split("\n"), [
      "multi",
      'check alice "100"',
      "check bob absent",
      'set alice "80"',
      'setex bob 60 "{\\"a\\":1}"',
      'getset alice "70"',
      "getdel job",
      "getdel job",
      "del nothing",
    ]);
  });

  test("conflict", async () => {
    await client.set("alice", "50");
    const t = client.transaction().set("bob", "1").check("alice", "100");
    await assert.rejects(t.execute(), (err: unknown) => {
      assert.ok(err instanceof zestdb.TransactionConflictError);
      assert.equal(err.code, zestdb.ReturnCode.TRANSACTION_CONFLICT);
      assert.equal(err.index, 1);
      assert.equal(err.command, 'check alice "100"');
      return true;
    });
    assert.equal(t.length, 0);
    assert.equal(await client.get("bob"), null);
  });

  test("refused by the server", async () => {
    await assert.rejects(client.transaction().set("a", "1").set("b", "").execute(), (err: unknown) => {
      assert.ok(err instanceof zestdb.EmptyValueError);
      assert.equal(err.command, 'set b ""');
      return true;
    });
    assert.equal(await client.get("a"), null);
  });

  test("accepts every write of one key", async () => {
    const transaction = client.transaction();
    const pipeline = client.pipeline();
    for (const queue of [transaction, pipeline] as zestdb.Transaction[]) {
      queue.setnx("a", "1", { ttl: 5 }).cas("a", "1", "2").deleteIf("a", "2");
      queue.incr("n", 2).decr("n").getex("n", 9, { raw: true });
      queue.jset("j", "/a", 1).jincr("j", "/a", -1).jdel("j", "/a");
      queue.expire("n", 5).expireat("n", 1).persist("n");
    }
    assert.equal(transaction.length, 12);
    const commands = pipeline._take().map(([command]) => command);
    await assert.rejects(transaction.execute(), zestdb.UnknownCommandError); // the fake server has no getex
    assert.deepEqual(server.commands.at(-1)!.split("\n"), ["multi", ...commands]);
  });

  test("arguments are checked when queued", () => {
    assert.throws(() => client.transaction().set("a key", "1"), RangeError);
    assert.deepEqual(server.commands, []);
  });
});

// --- pipeline ------------------------------------------------------------------------------------

describe("pipeline", () => {
  test("runs in one frame", async () => {
    const p = client.pipeline();
    p.set("a", "1").incr("a").get("a").get("absent").setnx("a", "x");
    assert.equal(p.length, 5);
    assert.deepEqual(await p.execute(), [null, 2, 2, null, false]);
    assert.equal(p.length, 0);
    assert.deepEqual(server.commands.slice(-5), ['set a "1"', "incr a 1", "get a", "get absent", 'setnx a "x"']);
  });

  test("errors", async () => {
    await client.set("text", "hello");
    const p = client.pipeline();
    p.incr("text").get("text");
    await assert.rejects(p.execute(), (err: zestdb.ZestError) => {
      assert.ok(err instanceof zestdb.NotAnIntegerError);
      assert.ok(err.results![0] instanceof zestdb.NotAnIntegerError);
      assert.equal(err.results![1], "hello");
      return true;
    });

    const results = await client.pipeline({ raiseOnError: false }).incr("text").get("text").execute();
    assert.ok(results[0] instanceof zestdb.NotAnIntegerError);
    assert.equal(results[1], "hello");
  });

  test("arguments are checked when queued", () => {
    assert.throws(() => client.pipeline().get("a key"), RangeError);
  });

  test("a pipeline left unexecuted is discarded", () => {
    const p = client.pipeline();
    p.set("a", "1").admin.flush();
    p[Symbol.dispose]();
    assert.equal(p.length, 0);
    assert.deepEqual(server.commands, []);
  });
});

// --- observe -------------------------------------------------------------------------------------

describe("observe", () => {
  const SET = '{"event":"set","key":"s:1","seq":7,"value":"{\\"n\\": \\"é\\"}"}\n';
  const DEL = '{"event":"del","key":"s:1","seq":9}\n';

  test("gives the events, split anywhere", async () => {
    const bytes = Buffer.from(SET + "\n" + DEL + SET);
    server.eventsWithReply = SET + DEL;
    const stream = await client.observe(zestdb.Match.PREFIX, "s:");
    const set = { type: "set", key: "s:1", value: { n: "é" }, seq: 7 };
    const del = { type: "del", key: "s:1", value: null, seq: 9 };
    const events: zestdb.Event[] = [];
    void (async () => {
      for (const byte of bytes) {
        server.observers[0]!.write(Buffer.of(byte));
        await sleep(1);
      }
    })();
    for await (const event of stream) {
      events.push(event);
      if (events.length === 2) await client.set("a", "1"); // the client has its own connection
      if (events.length === 5) break;
    }
    assert.deepEqual(events, [set, del, set, del, set]);
    assert.deepEqual(await stream.next(), { done: true, value: undefined }); // leaving the loop closed it
    assert.deepEqual(server.commands, ["observe sw s:", 'set a "1"']);
  });

  test("options", async () => {
    server.eventsWithReply = SET;
    const stream = await client.observe("eq", "s:1", { on: "set", raw: true });
    assert.equal((await stream.next()).value!.value, '{"n": "é"}');
    stream.close();
    (await client.observe(zestdb.Match.REGEX, "a+", { on: zestdb.EventType.DELETE })).close();
    assert.deepEqual(server.commands, ["observe eq s:1 on set", "observe re a+ on del"]);
  });

  test("errors", async () => {
    await assert.rejects(client.observe("sw", "a b"), RangeError);
    await assert.rejects(client.observe("sw", "a", { on: "get" as zestdb.EventType }), RangeError);
    await assert.rejects(client.observe("sw", "a", { resume: { historyId: "a b", seq: 1 } }), RangeError);
    assert.deepEqual(server.commands, []);
    await assert.rejects(client.observe("re", "("), zestdb.InvalidRegexError);
    server.eventsWithReply = '{"event":"?"}\n';
    await assert.rejects((await client.observe("sw", "a")).next(), zestdb.ProtocolError);
    await client.close();
    await assert.rejects(client.observe("sw", "a"), zestdb.ConnectionError);
  });

  test("expiries", async () => {
    server.eventsWithReply = '{"event":"expire","key":"s:1","seq":9}\n';
    const stream = await client.observe("sw", "s:", { on: [zestdb.EventType.SET, "expire"] });
    assert.deepEqual((await stream.next()).value, { type: "expire", key: "s:1", value: null, seq: 9 });
    stream.close();
    assert.deepEqual(server.commands, ["observe sw s: on set expire"]);
  });

  test("resumes from a position", async () => {
    server.eventsWithReply = SET + DEL;
    const stream = await client.observe("sw", "s:");
    assert.deepEqual(stream.position, { historyId: "h1", seq: 5 });
    await stream.next();
    stream.close();
    assert.deepEqual(stream.position, { historyId: "h1", seq: 7 }); // DEL is received, not given
    server.eventsWithReply = "";
    const again = await client.observe("sw", "s:", { on: "del", resume: stream.position });
    assert.deepEqual(again.position, { historyId: "h1", seq: 7 }); // not 5: the changes since 7 are still to come
    again.close();
    assert.equal(server.commands.at(-1), "observe sw s: on del from h1 7");
    await assert.rejects(client.observe("sw", "s:", { resume: { historyId: "lost", seq: 1 } }), zestdb.HistoryLostError);

    server.observeResponse = ""; // an older server
    server.eventsWithReply = SET;
    const old = await client.observe("sw", "s:");
    await old.next();
    assert.equal(old.position, null);
    old.close();
  });

  test("several patterns on one connection", async () => {
    const stream = await client.observe("sw", "s:");
    server.observers[0]!.write(SET + "\n" + DEL); // before the reply to the next observe
    server.eventsWithReply = '{"event":"set","key":"t","seq":3,"value":"x"}\n';
    await stream.observe("eq", "t", { on: "set", resume: { historyId: "h1", seq: 2 } });
    const seen: number[][] = [];
    for (let i = 0; i < 3; i++) seen.push([(await stream.next()).value!.seq, stream.position!.seq]);
    assert.deepEqual(seen, [[7, 2], [9, 2], [3, 3]]);

    // While next() waits; a refusal leaves the stream open
    server.eventsWithReply = "";
    const next = stream.next();
    await Promise.all([stream.observe("sw", "a"), stream.observe("sw", "b"), assert.rejects(stream.observe("re", "("), zestdb.InvalidRegexError)]);
    server.observers[0]!.write(DEL);
    assert.equal((await next).value!.seq, 9);

    const lost = stream.next();
    const pending = stream.observe("sw", "c");
    stream.close();
    await assert.rejects(pending, zestdb.ConnectionError);
    assert.ok((await lost).done);
    await assert.rejects(stream.observe("sw", "d"), zestdb.ConnectionError);
  });

  test("a lost connection rejects, after the events already received", async () => {
    server.eventsWithReply = SET;
    const stream = await client.observe("sw", "s:");
    server.dropConnections();
    await sleep(100);
    assert.equal((await stream.next()).value!.seq, 7);
    await assert.rejects(stream.next(), zestdb.ConnectionError);
    assert.ok((await stream.next()).done);
  });

  test("a silent server times out", async () => {
    const stream = await client.observe("sw", "s:");
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const next = stream.next();
      mock.timers.tick(zestdb.OBSERVE_TIMEOUT * 1000);
      await assert.rejects(next, zestdb.TimeoutError);
    } finally {
      mock.timers.reset();
    }
  });

  test("close() ends the iteration in progress", async () => {
    const stream = await client.observe("sw", "s:");
    setTimeout(() => stream.close(), 50);
    for await (const _ of stream) assert.fail();
  });
});

// --- connection ----------------------------------------------------------------------------------

describe("connection", () => {
  test("a reply is read whole wherever it is cut", async () => {
    await client.set("a", "1");
    await client.set("b", "x");
    const whole = [reply(0, "1", 1), reply(200), reply(0, "x", 1)].join("\r\n\r\n") + "\n";
    for (let cut = 1; cut < whole.length; cut++) {
      const inSeparator = "\r\n".includes(whole[cut - 1]!);
      if (!inSeparator && cut !== whole.length - 1) continue; // elsewhere, the chunk does not end with a newline
      server.cut = cut;
      assert.deepEqual(await client.pipeline().get("a").get("absent").get("b").execute(), [1, null, "x"]);
    }
  });

  test("reconnects when the server closed an idle connection", async () => {
    await client.set("a", "1");
    server.dropConnections();
    await sleep(200); // let the FIN reach the client
    assert.equal(await client.get("a"), 1);
    assert.equal(server.connections, 2);
  });

  test("no reconnect when disabled", async () => {
    const c = await open({ retryOnDisconnect: false });
    server.dropConnections();
    await sleep(200);
    await assert.rejects(c.get("a"), zestdb.ConnectionError);
    await c.close();
  });

  test("close is idempotent", async () => {
    await client.close();
    await client.close();
    assert.ok(client.closed);
    await assert.rejects(client.get("a"), zestdb.ConnectionError);
  });

  test("a reply that never comes times out, and the next command reconnects", async () => {
    const c = await open({ timeout: 0.2 });
    server.silent = true;
    await assert.rejects(c.get("a"), zestdb.TimeoutError);
    server.silent = false;
    assert.equal(await c.get("a"), null);
    assert.equal(server.connections, 3);
    await c.close();
  });
});
