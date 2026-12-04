import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listAddresses } from "../src/poolDb.js";
import { writePoolDb } from "./poolFixture.js";

const live = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const gone = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";

test("reads live miner addresses and skips deleted ones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "persepolis-db-"));
  const path = join(dir, "public-pool.sqlite");
  try {
    writePoolDb(path, [
      { address: live },
      { address: gone, deleted: true },
      { address: "not an address" },
    ]);
    assert.deepEqual(await listAddresses(path), [live]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
