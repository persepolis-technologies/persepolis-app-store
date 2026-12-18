import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deviceName, minerName, readPool } from "../src/pool.js";
import { buildReports } from "../src/reports.js";
import { writePoolDb } from "./poolFixture.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";

function jsonResponse(body) {
  return {
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify(body);
    },
  };
}

test("turns a pool device string into a canister miner name", () => {
  assert.equal(deviceName("cgminer"), "cgminer");
  assert.equal(deviceName("cgminer/4.11.1"), "cgminer");
  assert.equal(deviceName("Braiins OS"), "BraiinsOS");
  assert.equal(deviceName("unknown"), null);
  assert.equal(minerName("s21", "cgminer"), "s21");
  assert.equal(minerName("worker", "cgminer"), "cgminer");
  assert.equal(minerName("worker", "unknown"), "worker");
});

test("uses the device name when Public Pool only stored the default worker", async () => {
  const dir = await mkdtemp(join(tmpdir(), "persepolis-pool-"));
  const dbPath = join(dir, "public-pool.sqlite");
  writePoolDb(dbPath, [
    { address, clientName: "worker", sessionId: "aaaa1111", userAgent: "cgminer" },
    { address, clientName: "worker", sessionId: "bbbb2222", userAgent: "bitaxe" },
    { address, clientName: "s21", sessionId: "cccc3333", userAgent: "cgminer" },
    { address, clientName: "worker", sessionId: "dddd4444", userAgent: "cgminer", deleted: true },
  ]);
  try {
    const pool = await readPool({
      poolApiUrl: "http://pool.test/api",
      dbPath,
      fetchImpl: async (url) => {
        if (url.endsWith("/pool")) return jsonResponse({ totalMiners: 3, totalHashRate: 1, blockHeight: 100 });
        return jsonResponse({
          workers: [
            { name: "worker", sessionId: "aaaa1111", hashRate: 10, bestDifficulty: 1, lastSeen: "2026-12-03T19:39:40.000Z" },
            { name: "worker", sessionId: "bbbb2222", hashRate: 20, bestDifficulty: 2, lastSeen: "2026-12-03T19:39:40.000Z" },
            { name: "s21", sessionId: "cccc3333", hashRate: 30, bestDifficulty: 3, lastSeen: "2026-12-03T19:39:40.000Z" },
          ],
        });
      },
    });
    const named = Object.fromEntries(pool.workers.map((worker) => [worker.sessionId, worker.name]));
    assert.deepEqual(named, { aaaa1111: "cgminer", bbbb2222: "bitaxe", cccc3333: "s21" });
    assert.equal(pool.workers.find((worker) => worker.sessionId === "aaaa1111").stratumName, "worker");
    assert.equal(pool.workers.find((worker) => worker.sessionId === "cccc3333").userAgent, "cgminer");

    const { reports } = buildReports({
      workers: pool.workers,
      nowMs: Date.parse("2026-12-03T19:40:00.000Z"),
    });
    assert.deepEqual(reports.map((report) => report.name).sort(), ["bitaxe", "cgminer", "s21"]);

    const found = await readPool({
      poolApiUrl: "http://pool.test/api",
      dbPath,
      fetchImpl: async (url) => {
        if (url.endsWith("/pool")) {
          return jsonResponse({
            totalMiners: 1,
            totalHashRate: 1,
            blockHeight: 900_000,
            blocksFound: [
              { height: 900_000, minerAddress: address, worker: "worker", sessionId: "aaaa1111" },
              { height: 899_000, minerAddress: address, worker: "s21", sessionId: "cccc3333" },
              { height: 898_000, minerAddress: address, worker: "worker", sessionId: "dddd4444" },
            ],
          });
        }
        return jsonResponse({ workers: [] });
      },
    });
    assert.deepEqual(found.blocks.map((block) => [block.height, block.name]), [
      [900_000, "cgminer"],
      [899_000, "s21"],
      [898_000, "cgminer"],
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
