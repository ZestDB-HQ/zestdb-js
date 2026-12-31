/** Constants, enums and result objects. */

/** The server's default TCP port (`DBPort`). */
export const DEFAULT_PORT = 7321;
/** Default timeout, in seconds, for connecting and for each reply. */
export const DEFAULT_TIMEOUT = 5.0;
/** The server's internal key size limit, in UTF-8 bytes; the configured `MaxKeySize` may be lower. */
export const MAX_KEY_SIZE = 256;
/** Seconds without anything from the server, which sends a heartbeat every second, before `observe()` gives up. */
export const OBSERVE_TIMEOUT = 5.0;
/** Longest user name the server accepts. */
export const MAX_USERNAME_LENGTH = 64;
/** Largest request payload after authentication, in bytes. */
export const MAX_REQUEST_SIZE = 64 * 1024 * 1024;
/** Largest request payload before authentication, in bytes. */
export const MAX_AUTH_REQUEST_SIZE = 1024 * 1024;
/** Deepest nesting of Lua `zest.call` calls and triggers. */
export const MAX_SCRIPT_NESTING = 16;
/** `ttl()` result for a key without a TTL. */
export const TTL_PERSISTENT = -1;
/** `ttl()` result for a key that does not exist. */
export const TTL_MISSING = -2;

/** A value sent to or read from the server. A value that is neither a string nor a Uint8Array is stored as JSON. */
export type Value = string | number | boolean | null | object;
/** A key: a non-empty string without whitespace. */
export type Key = string;
/** A relative duration, in whole seconds. */
export type Duration = number;
/** An absolute date: milliseconds since the Unix epoch, or a Date. */
export type Timestamp = number | Date;

type ValueOf<T> = T[keyof T];

/** How a pattern selects keys in `count`, `keys`, `getBy`, `take`, `setBy`, `deleteBy` and `observe`. */
export const Match = {
  /** The key equals the pattern. */
  EXACT: "eq",
  /** The key starts with the pattern. */
  PREFIX: "sw",
  /** The key ends with the pattern. */
  SUFFIX: "ew",
  /** The key contains the pattern. */
  CONTAINS: "ct",
  /** The whole key matches an ECMAScript regex, without back-references. */
  REGEX: "re",
} as const;
export type Match = ValueOf<typeof Match>;

/** What happened to a key, in an `Event`. */
export const EventType = {
  /** A value was written, by any command: `set`, `setnx`, `cas`, `getset`, `jset`, `jdel`, `jincr`, `incr`, `setBy`, a transaction, a script... */
  SET: "set",
  /** The key was deleted, by `delete`, `deleteIf`, `getdel`, `take`, `deleteBy` or a transaction. */
  DELETE: "del",
  /** The key reached the end of its TTL. Only received when `on` asks for it. */
  EXPIRE: "expire",
} as const;
export type EventType = ValueOf<typeof EventType>;

/** A user's role: what commands it may run. */
export const Role = {
  /** Read commands and `info`. */
  READ: "read",
  /** Read and write commands, and `call`. */
  WRITE: "write",
  /** Every command, including those of `client.admin`. */
  ADMIN: "admin",
  /** Only the replication handshake, for a replica server. */
  REPLICA: "replica",
} as const;
export type Role = ValueOf<typeof Role>;

/** What a connection is used for, in `ClientInfo.kind`. */
export const ClientKind = {
  /** An ordinary connection. */
  CLIENT: "client",
  /** The link of an `observe`. */
  OBSERVER: "observer",
  /** The link of a replica server. */
  REPLICA: "replica",
} as const;
export type ClientKind = ValueOf<typeof ClientKind>;

/** The replication role of a server, in `Info.replication`. */
export const ReplicationRole = {
  PRIMARY: "primary",
  REPLICA: "replica",
} as const;
export type ReplicationRole = ValueOf<typeof ReplicationRole>;

/**
 * Parameters `client.admin.setConfig()` can change at runtime; values are the server's names. It also
 * takes `"CacheMemory"` and `"IndexMemory"`, in bytes, which are not here.
 */
export const ConfigParam = {
  SEG_SIZE: "SegSize",
  MAX_KEY_SIZE: "MaxKeySize",
  MAX_VALUE_SIZE: "MaxValueSize",
  CACHE_SIZE: "CacheSize",
  COMPACTING_INTERVAL: "CompactingInterval",
  FLUSH_INTERVAL: "FlushInterval",
  NETWORK_VALIDATION: "NetworkValidationStr",
  IS_DEBUG: "isDebug",
  JSON_ONLY: "jsonOnly",
  READ_ONLY: "readOnly",
  ARCHIVE_CREATION_DELAY: "ArchiveCreationDelay",
  AUTO_ARCHIVE_SAVING: "AutoArchiveSaving",
} as const;
export type ConfigParam = ValueOf<typeof ConfigParam>;

/** The server return codes this client knows, named after `ResultType::Code`; each non-zero one has its error class. */
export const ReturnCode = {
  SUCCESS: 0,
  NO_COMMAND: 100,
  UNKNOWN_COMMAND: 101,
  MISSING_KEY: 102,
  MISSING_VALUE: 103,
  MISSING_PATTERN: 104,
  MISSING_ARGUMENTS: 105,
  INVALID_MODE: 106,
  INVALID_REGEX: 107,
  INVALID_LIMIT: 108,
  INVALID_TTL: 109,
  MALFORMED_BATCH: 110,
  PAYLOAD_TOO_LARGE: 111,
  INVALID_INCREMENT: 112,
  INVALID_VALUE_FORMAT: 113,
  INVALID_POINTER: 114,
  KEY_NOT_FOUND: 200,
  INVALID_KEY: 201,
  INVALID_VALUE: 202,
  EMPTY_VALUE: 203,
  JSON_ONLY: 204,
  NOT_AN_INTEGER: 205,
  INTEGER_OVERFLOW: 206,
  KEY_EXISTS: 207,
  VALUE_MISMATCH: 208,
  ARCHIVE_NOT_FOUND: 209,
  INVALID_ARCHIVE: 210,
  TRANSACTION_CONFLICT: 211,
  NOT_JSON: 212,
  PATH_NOT_FOUND: 213,
  HISTORY_LOST: 214,
  INDEX_NOT_FOUND: 215,
  AUTH_FAILED: 300,
  PERMISSION_DENIED: 301,
  SESSION_REVOKED: 302,
  READ_ONLY: 303,
  RATE_LIMITED: 304,
  USER_EXISTS: 305,
  USER_NOT_FOUND: 306,
  INVALID_USER_NAME: 307,
  INVALID_ROLE: 308,
  LAST_ADMIN: 309,
  REPLICA_NOT_ALLOWED: 310,
  NOT_PRIMARY: 311,
  REPLICA_READ_ONLY: 312,
  CLIENT_NOT_FOUND: 313,
  UNKNOWN_CONFIG_PARAM: 400,
  INVALID_CONFIG_VALUE: 401,
  CONFIG_NOT_RELOADABLE: 402,
  RELOAD_FAILED: 403,
  INTERNAL_ERROR: 500,
  READ_FAILED: 501,
  WRITE_FAILED: 502,
  WAL_WRITE_FAILED: 503,
  ARCHIVE_FAILED: 504,
  RESTORE_FAILED: 505,
  SCRIPT_ERROR: 600,
  SCRIPT_NOT_FOUND: 601,
  FUNCTION_NOT_FOUND: 602,
  TRIGGER_REJECTED: 603,
  SCRIPT_LIMIT_EXCEEDED: 604,
} as const;
export type ReturnCode = ValueOf<typeof ReturnCode>;

/** One server reply, as returned by `Client.executeCommand()`. */
export class Reply {
  /** The return code; a code this client does not know is kept as is. */
  readonly code: number;
  /** The decoded `response` field: a string, a Buffer for a value that is not UTF-8, or an array or object for bulk commands. */
  readonly response: unknown;
  /** The number of entries read or modified. */
  readonly affectedRows: number;
  /** The response exactly as the server sent it, in base64 for a value that is not UTF-8. */
  readonly rawResponse: string;

  constructor(code: number, response: unknown, affectedRows: number, rawResponse = "") {
    this.code = code;
    this.response = response;
    this.affectedRows = affectedRows;
    this.rawResponse = rawResponse;
  }

  /** True if the command succeeded (code 0). */
  get ok(): boolean {
    return this.code === 0;
  }
}

/** A change of a key, received from `Client.observe()`. */
export interface Event {
  /** Whether a value was written, or the key deleted or expired. */
  readonly type: EventType;
  /** The key. */
  readonly key: string;
  /** The new value, decoded like `get()`; null for a deletion or an expiry. A stored `null` also gives null: check `type`. */
  readonly value: Value;
  /** The sequence number of the change. It grows with gaps, the writes of one transaction share it, and it starts over when the server restarts. */
  readonly seq: number;
}

/** Where an `Observer` is in the changes of its server, to resume from there. */
export interface Position {
  /** The history the number belongs to: the server draws a new one when it starts and after a `restore`. */
  readonly historyId: string;
  /** The number of the first change to receive. */
  readonly seq: number;
}

/** A database archive created by `save`. */
export interface Archive {
  /** The archive file name, as `restore()` takes it. */
  readonly name: string;
  /** When the archive was created. */
  readonly date: Date;
}

/** The replication state of a server. */
export interface ReplicationInfo {
  /** Whether the server is a primary or a replica. */
  readonly role: ReplicationRole;
  /** On a primary, the sequence number of its next write; on a replica, the next one it expects. */
  readonly nextSeq: number;
  /** The primary's history id; null on a replica. */
  readonly historyId: string | null;
  /** On a primary, the number of replicas streaming from it; null on a replica. */
  readonly replicas: number | null;
  /** On a replica, whether it is linked to its primary; null on a primary. */
  readonly connected: boolean | null;
  /** On a replica, the primary's address; null on a primary. */
  readonly primary: string | null;
}

/** The database summary returned by `Client.info()`. */
export interface Info {
  /** Number of keys, counting expired ones until the next compaction drops them. */
  readonly keys: number;
  /** Size of every file of the database folder. */
  readonly diskBytes: number;
  /** Share of `get` and `getBy` without a cache miss since startup, and only `get` records misses; null before the first read. */
  readonly cacheHitRatio: number | null;
  /** The latest archive, or null. */
  readonly lastArchive: Archive | null;
  /** The replication state, or null when replication is off. */
  readonly replication: ReplicationInfo | null;
  /** The server's JSON reply, for fields this client does not expose yet. */
  readonly raw: Record<string, any>;
}

/** A server user, as listed by `client.admin.users()`. */
export interface User {
  readonly name: string;
  readonly role: Role;
  /** The user only reaches the keys that start with it; null for every key. */
  readonly keyPrefix: string | null;
}

/** An open connection to the server, as listed by `client.admin.clients()`. */
export interface ClientInfo {
  /** Its number, for `client.admin.clientsKill()`; never reused while the server runs. */
  readonly id: number;
  /** The authenticated user, or null before the login. */
  readonly user: string | null;
  /** The client's address. */
  readonly ip: string;
  /** The client's port. */
  readonly port: number;
  /** What the connection is used for. */
  readonly kind: ClientKind;
  /** Seconds since it was opened. */
  readonly age: number;
}

/** A slow command, as listed by `client.admin.slowlog()`. */
export interface SlowCommand {
  /** When it ended. */
  readonly time: Date;
  /** Who sent it; `ZestLocalAdmin` for the server's console. */
  readonly user: string | null;
  /** The client's address, or null for the server's console. */
  readonly ip: string | null;
  /** The command, up to 500 characters, with its passwords masked. */
  readonly command: string;
  /** Its return code. */
  readonly code: number;
  /** How long it ran, in milliseconds. */
  readonly ms: number;
}

/** The loaded Lua scripts, as listed by `client.admin.scripts()`; each list is sorted by name. */
export interface ScriptList {
  /** Script names. */
  readonly scripts: string[];
  /** Functions registered for `call`. */
  readonly functions: string[];
  /** Registered triggers. */
  readonly triggers: string[];
}

/** The outcome of `client.admin.scriptReload()`. */
export interface ReloadResult {
  /** Scripts loaded or reloaded. */
  readonly loaded: string[];
  /** Scripts that failed to load; the server logs why. */
  readonly failed: string[];
}

/** Build an Info from the JSON reply of `info`. */
export function parseInfo(data: Record<string, any>): Info {
  const archive = data.lastArchive;
  const repl = data.replication;
  return {
    keys: Number(data.keys ?? 0),
    diskBytes: Number(data.diskBytes ?? 0),
    cacheHitRatio: data.cacheHitRatio ?? null,
    lastArchive: archive ? { name: archive.name, date: new Date(archive.date) } : null,
    replication: repl
      ? {
          role: repl.role,
          nextSeq: Number(repl.nextSeq ?? 0),
          historyId: repl.historyId ?? null,
          replicas: repl.replicas ?? null,
          connected: repl.connected ?? null,
          primary: repl.primary ?? null,
        }
      : null,
    raw: data,
  };
}
