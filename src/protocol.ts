/** Wire format: request framing, value quoting and reply parsing (see ZestDB docs/protocol.md). */

import { createHash } from "node:crypto";
import { ProtocolError } from "./errors.ts";
import { EventType, Reply, type Event, type Value } from "./types.ts";

/** Put a value between double quotes, escaping `\` and `"` the way the server reads them. */
export function quote(value: string): string {
  return '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';
}

/** The sha256(username + password) token sent to authenticate. */
export function token(username: string, password: string): string {
  return createHash("sha256").update(username + password).digest("hex");
}

/** A string is sent as is, bytes too; anything else as JSON. */
export function encodeValue(value: unknown): string {
  if (value instanceof Uint8Array) {
    // A command is a string: the bytes above 0x7F go through it as lone surrogates, see encodeCommand()
    return Buffer.from(value).toString("latin1").replace(/[\x80-\xff]/g, (c) => String.fromCharCode(0xdc00 + c.charCodeAt(0)));
  }
  return typeof value === "string" ? value : encodeJson(value);
}

/** The bytes of a command, with those that encodeValue() took from a Uint8Array. */
function encodeCommand(command: string): Buffer {
  const parts = command.split(/([\udc80-\udcff]+)/u);
  if (parts.length === 1) return Buffer.from(command, "utf8");
  // The odd parts are the lone surrogates; "latin1" keeps the low byte of each one
  return Buffer.concat(parts.map((part, i) => Buffer.from(part, i % 2 ? "latin1" : "utf8")));
}

/** Any value as JSON, strings included. */
export function encodeJson(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError(`cannot store ${typeof value} as JSON`);
  return json;
}

/** Valid JSON starts an object, an array or a string, or is just a number, a boolean or null. */
const MAYBE_JSON = /^[ \t\r\n]*(?:[{["]|(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)[ \t\r\n]*$)/;

/** Decode a stored text that is valid JSON; return any other text unchanged. */
export function decodeValue(text: string): unknown {
  if (!MAYBE_JSON.test(text)) return text; // failing to decode it would cost more than reading its reply
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Decode a value of a row or of an event: a text, or `{"base64": ...}` if it is not UTF-8. */
export function decodeRow(value: string | { base64: string }, raw = false): Value {
  if (typeof value !== "string") return Buffer.from(value.base64, "base64");
  return raw ? value : (decodeValue(value) as Value);
}

/** One request: a 4-byte length, then each command as a 4-byte length and its bytes. */
export function buildFrame(commands: string[]): Buffer {
  const parts: Buffer[] = [Buffer.alloc(4)];
  for (const command of commands) {
    const raw = encodeCommand(command);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(raw.length);
    parts.push(head, raw);
  }
  const frame = Buffer.concat(parts);
  frame.writeUInt32BE(frame.length - 4);
  return frame;
}

const WHITESPACE = " \t\r\n";

/**
 * Parse `count` replies from what was received so far, or return null if more bytes are needed.
 *
 * Replies carry no length: they are JSON objects separated by whitespace, and an embedded JSON value
 * may itself hold newlines, so each object is delimited in turn rather than split on separators.
 */
export function parseReplies(data: Buffer, count: number): Reply[] | null {
  return parseText(data.toString("utf8"), count, WHITESPACE);
}

/** Parse the JSON array of replies that a `multi` returns, keeping the text of each one. */
export function parseResults(array: string, count: number): Reply[] {
  const replies = parseText(array.slice(1, -1), count, WHITESPACE + ",");
  if (!replies) throw new ProtocolError(`unexpected transaction result: ${JSON.stringify(array.slice(0, 200))}`);
  return replies;
}

function parseText(text: string, count: number, separators: string): Reply[] | null {
  const replies: Reply[] = [];
  let pos = 0;
  while (replies.length < count) {
    while (pos < text.length && separators.includes(text[pos]!)) pos++;
    if (pos === text.length) return null;
    const end = objectEnd(text, pos);
    if (end === null) return null; // an incomplete object
    const source = text.slice(pos, end);
    let obj: unknown;
    try {
      obj = JSON.parse(source);
    } catch {
      throw new ProtocolError(`unexpected reply: ${JSON.stringify(source.slice(0, 200))}`);
    }
    if (typeof obj !== "object" || obj === null || Array.isArray(obj) || !("code" in obj)) {
      throw new ProtocolError(`unexpected reply: ${JSON.stringify(source.slice(0, 200))}`);
    }
    replies.push(toReply(obj as Record<string, unknown>, source));
    pos = end;
  }
  for (; pos < text.length; pos++) {
    if (!separators.includes(text[pos]!)) throw new ProtocolError("the server sent more replies than commands");
  }
  return replies;
}

/** Parse one line of an `observe` stream; with `raw`, the value is left as the stored text. */
export function parseEvent(line: Buffer, raw: boolean): Event {
  const text = line.toString("utf8");
  let obj: any;
  try {
    obj = JSON.parse(text);
  } catch {
    // reported below
  }
  const isSet = obj?.event === EventType.SET;
  if (
    (!isSet && obj?.event !== EventType.DELETE && obj?.event !== EventType.EXPIRE) ||
    typeof obj.key !== "string" ||
    typeof obj.seq !== "number" ||
    (isSet && typeof obj.value !== "string" && typeof obj.value?.base64 !== "string")
  ) {
    throw new ProtocolError(`unexpected event: ${JSON.stringify(text.slice(0, 200))}`);
  }
  const value = isSet ? decodeRow(obj.value, raw) : null;
  return { type: obj.event, key: obj.key, value, seq: obj.seq };
}

/** The index just past the JSON object starting at `start`, or null if it is not complete yet. */
function objectEnd(text: string, start: number): number | null {
  if (text[start] !== "{") {
    throw new ProtocolError(`unexpected reply: ${JSON.stringify(text.slice(start, start + 200))}`);
  }
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return i + 1;
  }
  return null;
}

function toReply(obj: Record<string, unknown>, source: string): Reply {
  const response = "response" in obj ? obj.response : "";
  // A value that is not UTF-8
  const decoded = obj.encoding === "base64" ? Buffer.from(response as string, "base64") : response;
  return new Reply(Number(obj.code), decoded, Number(obj.affectedRows ?? 0), rawResponse(response, source));
}

function rawResponse(response: unknown, source: string): string {
  if (typeof response === "string") return response;
  // The server writes {"affectedRows":N,"code":N,"response":<value>} with the value last and verbatim
  const marker = source.indexOf('"response":');
  if (marker === -1) return JSON.stringify(response);
  return source.slice(marker + '"response":'.length, -1);
}
