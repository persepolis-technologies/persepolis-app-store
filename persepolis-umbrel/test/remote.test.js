import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { writePoolDb } from "./poolFixture.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const principal = "aaaaa-aa";
const now = Date.parse("2026-12-03T19:40:00.000Z");

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

test("pairs principals locally and reboots a matched miner from a pulled intent", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "persepolis-remote-"));
  const poolDbPath = join(dataDir, "public-pool.sqlite");
  writePoolDb(poolDbPath, [{ address, clientName: "bitaxe", sessionId: "abcd1234", userAgent: "bitaxe" }]);
  await writeFile(join(dataDir, "config.json"), JSON.stringify({
    poolApiUrl: "http://pool.test/api",
    intervalSeconds: 60,
    enabled: true,
    canisterId: "ruzk3-viaaa-aaaae-qku6a-cai",
    icHost: "https://icp-api.io",
    controllers: [],
  }));

  const synced = [];
  const acked = [];
  const rebooted = [];
  const canister = {
    async poolStats() {
      return { paused: false, minerCount: "1", activeMinerCount: "1", totalHashrateHs: "10", asOf: null };
    },
    async submitReports(reports) {
      return { ok: true, accepted: reports.length, at: "2026-12-03T19:40:05.000Z" };
    },
    async submitBlocks() {
      return { ok: true, accepted: 0, at: "2026-12-03T19:40:06.000Z" };
    },
    async getMiner(btcAddress, name) {
      return { btcAddress, name, owner: "owner", active: true, paused: false, lastSeen: "2026-12-03T19:40:05.000Z" };
    },
    async setControllers(controllers) {
      synced.push(controllers);
      return { ok: true };
    },
    async pullIntents() {
      return synced.at(-1)?.includes(principal)
        ? [{ id: 7n, btcAddress: address, name: "bitaxe", status: "pending" }]
        : [];
    },
    async ackIntent(id, result) {
      acked.push({ id, result });
      return { ok: true };
    },
  };

  const app = await createApp({
    dataDir,
    env: {},
    fetchImpl: async (url) => {
      if (String(url).endsWith("/pool")) {
        return jsonResponse({ totalMiners: 1, totalHashRate: 1_000, blockHeight: 100 });
      }
      return jsonResponse({
        workers: [{
          name: "bitaxe",
          sessionId: "abcd1234",
          bestDifficulty: "42.9",
          hashRate: 1_200_000_000_000.8,
          startTime: "2026-12-03T19:00:00.000Z",
          lastSeen: "2026-12-03T19:39:40.000Z",
          userAgent: "Bitaxe",
        }],
      });
    },
    now: () => now,
    canister,
    poolDbPath,
    scan: async () => [{ kind: "bitaxe", ip: "192.168.1.20", stratumUser: `${address}.bitaxe`, hostname: "bitaxe" }],
    reboot: async (device) => {
      rebooted.push(device);
      return { ok: true };
    },
  });

  const server = await app.listen(0, "127.0.0.1");
  const { port } = server.address();
  try {
    const paired = await fetch(`http://127.0.0.1:${port}/api/controllers`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ controllers: [principal] }),
    });
    assert.equal(paired.status, 200);
    assert.deepEqual(synced.at(-1), [principal]);

    await app.cycle({ submit: true });
    assert.deepEqual(rebooted, [{ kind: "bitaxe", ip: "192.168.1.20" }]);
    assert.equal(acked[0].id, 7n);
    assert.equal(acked[0].result.ok, true);
    assert.equal(app.status().devices[0].matched, true);

    const cleared = await fetch(`http://127.0.0.1:${port}/api/controllers`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ controllers: [] }),
    });
    assert.equal(cleared.status, 200);
    assert.deepEqual(synced.at(-1), []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});
