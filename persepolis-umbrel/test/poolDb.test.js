import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listAddresses, listClients } from "../src/poolDb.js";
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
    assert.deepEqual(await listClients(path), [
      { address: live, name: "bitaxe", sessionId: "abcd1234", userAgent: null },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reads a device name and still works when the pool has no user agent column", async () => {
  const dir = await mkdtemp(join(tmpdir(), "persepolis-db-"));
  const path = join(dir, "public-pool.sqlite");
  try {
    writePoolDb(path, [{ address: live, clientName: "worker", sessionId: "abcd1234", userAgent: "cgminer" }]);
    assert.deepEqual(await listClients(path), [
      { address: live, name: "worker", sessionId: "abcd1234", userAgent: "cgminer" },
    ]);

    const db = new Database(path);
    db.exec("ALTER TABLE ClientEntity DROP COLUMN userAgent");
    db.close();
    assert.equal((await listClients(path))[0].userAgent, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
