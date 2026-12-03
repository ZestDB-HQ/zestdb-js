import assert from "node:assert/strict";
import { test } from "node:test";
import * as zestdb from "../src/index.ts";

test("exposes the same constants as zestdb-py", () => {
  assert.equal(zestdb.DEFAULT_PORT, 7321);
  assert.equal(zestdb.MAX_REQUEST_SIZE, 64 * 1024 * 1024);
  assert.equal(zestdb.TTL_PERSISTENT, -1);
  assert.equal(zestdb.TTL_MISSING, -2);
});
