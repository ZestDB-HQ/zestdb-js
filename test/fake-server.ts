/** A minimal in-process ZestDB server speaking the real wire format, for tests. */

import { createHash } from "node:crypto";
import * as net from "node:net";

export const USER = "bob";
export const PASSWORD = "s3cret";

/** Same output as the server's ZestDB::responseToJson: only {...} / [...] JSON is embedded verbatim. */
export function reply(code = 0, response = "", rows = 0): string {
  const out = `{"affectedRows":${rows},"code":${code},"response":`;
  if ((response.startsWith("{") || response.startsWith("[")) && isJson(response)) return out + response + "}";
  return out + JSON.stringify(response) + "}";
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Read the quoted values of a command tail, as the server does. */
function unquoteAll(text: string): string[] {
  const values: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '"') {
      i++;
      continue;
    }
    i++;
    let out = "";
    while (text[i] !== '"') {
      if (text[i] === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) i++;
      out += text[i];
      i++;
    }
    values.push(out);
    i++;
  }
  return values;
}

export class FakeServer {
  store = new Map<string, string>();
  connections = 0;
  commands: string[] = [];
  /** When true, commands are recorded but never answered. */
  silent = false;
  /** Where to cut each reply, to send it in two chunks; null to send it whole. */
  cut: number | null = null;
  port = 0;
  observers: net.Socket[] = [];
  /** Sent along with the reply to `observe`. */
  eventsWithReply = "";
  /** The response to `observe`; an older server gives an empty one. */
  observeResponse = '{"historyId":"h1","nextSeq":5}';
  readonly #sockets = new Set<net.Socket>();
  readonly #server = net.createServer((socket) => this.#serve(socket));

  static async start(): Promise<FakeServer> {
    const server = new FakeServer();
    await new Promise<void>((resolve) => server.#server.listen(0, "127.0.0.1", resolve));
    server.port = (server.#server.address() as net.AddressInfo).port;
    return server;
  }

  /** Close every client connection, as a server dropping idle connections does. */
  dropConnections(): void {
    for (const socket of this.#sockets) socket.end();
    this.#sockets.clear();
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  #serve(socket: net.Socket): void {
    this.connections++;
    this.#sockets.add(socket);
    socket.on("error", () => {});
    let buf = Buffer.alloc(0);
    let authed = false;
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
        const body = buf.subarray(4, 4 + buf.readUInt32BE(0));
        buf = buf.subarray(4 + body.length);
        const commands: string[] = [];
        for (let pos = 0; pos < body.length; ) {
          const size = body.readUInt32BE(pos);
          commands.push(body.subarray(pos + 4, pos + 4 + size).toString("utf8"));
          pos += 4 + size;
        }
        if (!authed) {
          const expected = `Authorization: ${USER}.` + createHash("sha256").update(USER + PASSWORD).digest("hex");
          if (commands.length !== 1 || commands[0] !== expected) {
            socket.end(reply(300) + "\n");
            return;
          }
          authed = true;
          socket.write(reply() + "\n");
          continue;
        }
        this.commands.push(...commands);
        if (commands[0]!.startsWith("observe ") && !commands[0]!.endsWith(" (")) {
          if (commands[0]!.includes(" from lost ")) {
            socket.write(reply(214) + "\n");
            continue;
          }
          this.observers.push(socket);
          socket.write(reply(0, this.observeResponse) + "\n" + this.eventsWithReply);
          continue;
        }
        if (this.silent) continue;
        const text = commands.map((c) => this.handle(c)).join("\r\n\r\n") + "\n";
        const cut = this.cut ?? text.length;
        socket.write(text.slice(0, cut));
        if (cut < text.length) setTimeout(() => socket.write(text.slice(cut)), 5);
      }
    });
  }

  /** No value of the tests that use it holds a line break. */
  multi(commands: string[]): string {
    const before = new Map(this.store);
    const results: string[] = [];
    for (const [index, command] of commands.entries()) {
      const result = this.handle(command);
      const { code } = JSON.parse(result) as { code: number };
      const isCheck = command.startsWith("check ");
      if (code !== 0 && (isCheck || code !== 200)) {
        this.store.clear();
        for (const [key, value] of before) this.store.set(key, value);
        return JSON.stringify({ affectedRows: 0, code: isCheck ? 211 : code, response: { index, code } });
      }
      results.push(result);
    }
    return `{"affectedRows":0,"code":0,"response":[${results.join(",")}]}`;
  }

  handle(command: string): string {
    if (command.startsWith("multi\n")) return this.multi(command.split("\n").slice(1));
    const space = command.indexOf(" ");
    const name = space === -1 ? command : command.slice(0, space);
    const rest = space === -1 ? "" : command.slice(space + 1);
    const key = rest.split(" ")[0]!;
    const values = unquoteAll(rest);
    const store = this.store;
    switch (name) {
      case "set":
      case "setex":
      case "setexat":
        if (values.length === 1 && values[0] === "") return reply(203);
        store.set(key, values[0]!);
        return reply(0, "", 1);
      case "get":
        return store.has(key) ? reply(0, store.get(key), 1) : reply(200);
      case "del":
        return store.delete(key) ? reply(0, "", 1) : reply(200);
      case "user":
        if (rest !== "ls") return reply(0, "", 1);
        return reply(0, '[{"role":"admin","user":"a"},{"keyPrefix":"p:","role":"read","user":"b"}]', 2);
      case "slowlog":
        if (rest === "clear") return reply(0, "", 2);
        return reply(
          0,
          '[{"time":"2026-12-21T09:20:11.904Z","user":"bob","ip":"10.0.0.9","command":"keys","code":0,"ms":412.7},' +
            '{"time":"2026-12-21T09:20:10.000Z","user":"ZestLocalAdmin","ip":null,"command":"save","code":504,"ms":120}]',
          2,
        );
      case "clients":
        if (rest !== "") return rest === "kill 3" ? reply(0, "", 1) : reply(313);
        return reply(
          0,
          '[{"age":7,"id":3,"ip":"10.0.0.8","kind":"client","port":4242,"user":"bob"},{"age":0,"id":9,"ip":"::1","kind":"observer","port":1,"user":null}]',
          2,
        );
      case "check":
        if (rest === `${key} absent`) return reply(store.has(key) ? 207 : 0);
        if (!store.has(key)) return reply(200);
        return reply(store.get(key) === values[0] ? 0 : 208);
      case "jget":
      case "jset":
      case "jdel": {
        // Only the fields of the document itself
        if (!store.has(key)) return reply(200);
        if (!values[0]!.startsWith("/")) return reply(114);
        const doc = JSON.parse(store.get(key)!) as Record<string, unknown>;
        const field = values[0]!.slice(1);
        if (name !== "jset" && !(field in doc)) return reply(213);
        if (name === "jget") return reply(0, JSON.stringify(doc[field]), 1);
        if (name === "jset") doc[field] = JSON.parse(values[1]!);
        else delete doc[field];
        store.set(key, JSON.stringify(doc));
        return reply(0, "", 1);
      }
      case "getdel": {
        const old = store.get(key);
        return store.delete(key) ? reply(0, old, 1) : reply(200);
      }
      case "getset": {
        const old = store.get(key) ?? "";
        store.set(key, values[0]!);
        return reply(0, old, 1);
      }
      case "delif":
        if (!store.has(key)) return reply(200);
        if (store.get(key) !== values[0]) return reply(208);
        store.delete(key);
        return reply(0, "", 1);
      case "setnx":
        if (store.has(key)) return reply(207);
        store.set(key, values[0]!);
        return reply(0, "", 1);
      case "cas":
        if (store.get(key) !== values[0]) return reply(208);
        store.set(key, values[1]!);
        return reply(0, "", 1);
      case "incr":
      case "decr": {
        const current = Number(store.get(key) ?? "0");
        if (!Number.isInteger(current)) return reply(205);
        const delta = Number(rest.split(" ")[1]) * (name === "incr" ? 1 : -1);
        store.set(key, String(current + delta));
        return reply(0, store.get(key), 1);
      }
      case "exists": {
        const found = store.has(key);
        return reply(0, found ? "true" : "false", Number(found));
      }
      case "getby": {
        const prefix = rest.split(" ")[1]!;
        const items = [...store.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, v]) => ({ [k]: v }));
        return reply(0, JSON.stringify(items), items.length);
      }
      case "observe":
        return reply(107);
      case "call":
        return reply(600, "lib.lua:3: JSON expected");
      default:
        return reply(101);
    }
  }
}
