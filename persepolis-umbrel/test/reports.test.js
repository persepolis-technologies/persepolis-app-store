import assert from "node:assert/strict";
import test from "node:test";
import { buildReports } from "../src/reports.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const now = Date.parse("2026-12-03T19:40:00.000Z");

function worker(overrides) {
  return {
    btcAddress: address,
    name: "bitaxe",
    sessionId: "abcd1234",
    bestDifficulty: "20000.90",
    hashRate: 1_500_000_000_000.7,
    startTime: "2026-12-03T19:00:00.000Z",
    lastSeen: "2026-12-03T19:39:30.000Z",
    userAgent: "Bitaxe",
    ...overrides,
  };
}

test("sums active sessions for one worker and drops a quiet one", () => {
  const { reports, miners } = buildReports({
    nowMs: now,
    workers: [
      worker({ sessionId: "aaaa1111", hashRate: 1_000_000_000_000, bestDifficulty: "10.2" }),
      worker({ sessionId: "bbbb2222", hashRate: 500_000_000_000.4, bestDifficulty: "40.9", lastSeen: "2026-12-03T19:39:50.000Z" }),
      worker({ name: "nano", hashRate: 9_000, lastSeen: "2026-12-03T18:00:00.000Z", bestDifficulty: 4 }),
    ],
  });

  assert.equal(reports.length, 1);
  assert.equal(reports[0].name, "bitaxe");
  assert.equal(reports[0].hashrateHs, 1_500_000_000_000n);
  assert.deepEqual(reports[0].deviceCount, [2n]);
  assert.equal(reports[0].bestDifficulty, 40n);
  assert.deepEqual(reports[0].sessionId, ["bbbb2222"]);
  assert.deepEqual(reports[0].userAgent, ["Bitaxe"]);
  assert.equal(reports[0].sessionStartedAt.length, 1);

  const quiet = miners.find((miner) => miner.name === "nano");
  assert.equal(quiet.state, "quiet");
  assert.equal(quiet.hashrateLabel, "9.00 kH/s");
  assert.match(quiet.reason, /3 minutes/);
});

test("skips invalid names and over-limit hashrate without dropping the valid worker", () => {
  const { reports, miners } = buildReports({
    nowMs: now,
    workers: [
      worker({ name: "ok" }),
      worker({ name: "has space" }),
      worker({ name: "too-hot", hashRate: 10_000_000_000_000_000_001 }),
    ],
  });
  assert.deepEqual(reports.map((report) => report.name), ["ok"]);
  assert.equal(miners.find((miner) => miner.name === "has space").state, "skipped");
  assert.equal(miners.find((miner) => miner.name === "too-hot").state, "skipped");
});

test("omits a session start that is outside the canister window", () => {
  const { reports } = buildReports({
    nowMs: now,
    workers: [worker({ startTime: "2008-01-01T00:00:00.000Z" })],
  });
  assert.deepEqual(reports[0].sessionStartedAt, []);
  assert.equal(reports[0].hashrateHs > 0n, true);
});

test("returns no reports when every worker is quiet or missing", () => {
  const quiet = buildReports({
    nowMs: now,
    workers: [worker({ lastSeen: "2026-12-03T19:00:00.000Z" })],
  });
  assert.equal(quiet.reports.length, 0);
  assert.equal(quiet.miners[0].state, "quiet");

  const empty = buildReports({ nowMs: now, workers: [] });
  assert.deepEqual(empty, { reports: [], miners: [] });
});
