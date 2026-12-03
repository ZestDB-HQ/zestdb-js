/** Official JavaScript client for ZestDB. */

/** The server's default TCP port (`DBPort`). */
export const DEFAULT_PORT = 7321;
/** Default timeout, in seconds, for connecting and for each reply. */
export const DEFAULT_TIMEOUT = 5.0;
/** The server's internal key size limit, in UTF-8 bytes; the configured `MaxKeySize` may be lower. */
export const MAX_KEY_SIZE = 256;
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
