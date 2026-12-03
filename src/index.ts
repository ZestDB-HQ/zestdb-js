/** Official JavaScript client for ZestDB. */

import { createRequire } from "node:module";

export { Admin, Client, Pipeline, PipelineAdmin, connect, replicationLag } from "./client.ts";
export type { ConnectOptions, GetOptions, LimitOptions, PipelineOptions, SetOptions } from "./client.ts";
export * from "./errors.ts";
export { quote, token } from "./protocol.ts";
export {
  DEFAULT_PORT,
  DEFAULT_TIMEOUT,
  MAX_AUTH_REQUEST_SIZE,
  MAX_KEY_SIZE,
  MAX_REQUEST_SIZE,
  MAX_SCRIPT_NESTING,
  MAX_USERNAME_LENGTH,
  TTL_MISSING,
  TTL_PERSISTENT,
  ConfigParam,
  Match,
  ReplicationRole,
  Reply,
  ReturnCode,
  Role,
} from "./types.ts";
export type { Archive, Duration, Info, Key, ReloadResult, ReplicationInfo, ScriptList, Timestamp, User, Value } from "./types.ts";

/** The package version. */
export const version: string = createRequire(import.meta.url)("../package.json").version;
