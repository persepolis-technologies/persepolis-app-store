import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { writePoolDb } from "./poolFixture.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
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

async function boot(fetchImpl, canisterExtras = {}, rows = [{ address }]) {
  const dataDir = await mkdtemp(join(tmpdir(), "persepolis-app-"));
  const poolDbPath = join(dataDir, "public-pool.sqlite");
  writePoolDb(poolDbPath, rows);
  await writeFile(join(dataDir, "config.json"), JSON.stringify({
    poolApiUrl: "http://pool.test/api",
    intervalSeconds: 60,
    enabled: true,
    canisterId: "ruzk3-viaaa-aaaae-qku6a-cai",
    icHost: "https://icp-api.io",
  }));
  const submitted = [];
  submitted.blocks = [];
  const canister = {
    async poolStats() {
      return { paused: false, minerCount: "0", activeMinerCount: "0", totalHashrateHs: "0", asOf: null };
    },
    async submitReports(reports) {
      submitted.push(reports);
      return { ok: true, accepted: reports.length, at: "2026-12-03T19:40:05.000Z" };
    },
    async submitBlocks(blocks) {
      submitted.blocks.push(blocks);
      const unknown = blocks.findIndex((block) => block.name === "missing");
      if (unknown >= 0) {
        return {
          ok: false,
          dropIndex: unknown,
          message: `block ${blocks[unknown].height} for ${blocks[unknown].btcAddress} was not saved. That address has no miner stored on Persepolis yet.`,
        };
      }
      return { ok: true, accepted: blocks.length, at: "2026-12-03T19:40:06.000Z" };
    },
    async getMiner(btcAddress, name) {
      return { btcAddress, name, owner: canister.owner, active: true, paused: false, lastSeen: "2026-12-03T19:40:05.000Z" };
    },
    ...canisterExtras,
  };
  const app = await createApp({
    dataDir,
    env: {},
    fetchImpl,
    now: () => now,
    canister,
    poolDbPath,
  });
  canister.owner = app.state.principal;
  return { app, submitted, dataDir };
}

test("pushes one active worker and reads it back", async () => {
  const { app, submitted, dataDir } = await boot(async (url) => {
    if (url.endsWith("/pool")) return jsonResponse({ totalMiners: 1, totalHashRate: 1_000, blockHeight: 100 });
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
  });
  try {
    await app.cycle({ submit: true });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0][0].name, "bitaxe");
    assert.equal(submitted[0][0].btcAddress, address);
    assert.equal(submitted[0][0].hashrateHs, 1_200_000_000_000n);
    assert.equal(submitted[0][0].bestDifficulty, 42n);
    const status = app.status();
    assert.equal(status.lastPush.outcome, "ok");
    assert.equal(status.lastPush.accepted, 1);
    assert.equal(status.miners[0].canister.ownerMatches, true);
    assert.notEqual(status.principal, "2vxsx-fae");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("names a default worker after the device Public Pool shows", async () => {
  const { app, submitted, dataDir } = await boot(async (url) => {
    if (url.endsWith("/pool")) return jsonResponse({ totalMiners: 1, totalHashRate: 1_000, blockHeight: 100 });
    return jsonResponse({
      workers: [{
        name: "worker",
        sessionId: "abcd1234",
        bestDifficulty: "12.4",
        hashRate: 80_000_000_000,
        startTime: "2026-12-03T19:00:00.000Z",
        lastSeen: "2026-12-03T19:39:40.000Z",
      }],
    });
  }, {}, [{ address, clientName: "worker", sessionId: "abcd1234", userAgent: "cgminer" }]);
  try {
    await app.cycle({ submit: true });
    assert.equal(submitted[0][0].name, "cgminer");
    assert.deepEqual(submitted[0][0].userAgent, ["cgminer"]);
    assert.equal(app.status().miners[0].name, "cgminer");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("pushes a found block with the miner, and still tries when the miner is quiet", async () => {
  const found = {
    height: 900_000,
    minerAddress: address,
    worker: "bitaxe",
    sessionId: "abcd1234",
  };
  const live = await boot(async (url) => {
    if (url.endsWith("/pool")) {
      return jsonResponse({ totalMiners: 1, totalHashRate: 1_000, blockHeight: 900_000, blocksFound: [found] });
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
  });
  try {
    await live.app.cycle({ submit: true });
    assert.equal(live.submitted.blocks.length, 1);
    assert.equal(live.submitted.blocks[0][0].height, 900_000n);
    assert.equal(live.submitted.blocks[0][0].name, "bitaxe");
    assert.match(live.app.status().lastPush.message, /1 miner and 1 block/);
    assert.equal(live.app.status().blocks[0].state, "included");
  } finally {
    await rm(live.dataDir, { recursive: true, force: true });
  }

  const quiet = await boot(async (url) => {
    if (url.endsWith("/pool")) {
      return jsonResponse({
        totalMiners: 1,
        totalHashRate: 0,
        blockHeight: 900_000,
        blocksFound: [{ ...found, worker: "missing" }],
      });
    }
    return jsonResponse({
      workers: [{ name: "bitaxe", hashRate: 10, bestDifficulty: 1, lastSeen: "2026-12-03T18:00:00.000Z" }],
    });
  });
  try {
    await quiet.app.cycle({ submit: true });
    assert.equal(quiet.submitted.length, 0);
    assert.equal(quiet.submitted.blocks.length, 1);
    assert.equal(quiet.app.status().lastPush.outcome, "skipped");
    assert.match(quiet.app.status().lastPush.message, /no miner stored/);
  } finally {
    await rm(quiet.dataDir, { recursive: true, force: true });
  }
});

test("does not push when the pool is down, the miner is quiet, or the canister is paused", async () => {
  const down = await boot(async () => {
    throw new Error("connect ECONNREFUSED 10.0.0.2:2019");
  });
  try {
    await down.app.cycle({ submit: true });
    assert.equal(down.submitted.length, 0);
    assert.equal(down.app.status().pool.ok, false);
    assert.match(down.app.status().lastPush.message, /Could not reach Public Pool/);
  } finally {
    await rm(down.dataDir, { recursive: true, force: true });
  }

  const quiet = await boot(async (url) => {
    if (url.endsWith("/pool")) return jsonResponse({ totalMiners: 1, totalHashRate: 0, blockHeight: 100 });
    return jsonResponse({
      workers: [{ name: "bitaxe", hashRate: 10, bestDifficulty: 1, lastSeen: "2026-12-03T18:00:00.000Z" }],
    });
  });
  try {
    await quiet.app.cycle({ submit: true });
    assert.equal(quiet.submitted.length, 0);
    assert.equal(quiet.app.status().miners[0].state, "quiet");
    assert.match(quiet.app.status().lastPush.message, /3 minutes/);
  } finally {
    await rm(quiet.dataDir, { recursive: true, force: true });
  }

  const paused = await boot(async (url) => {
    if (url.endsWith("/pool")) return jsonResponse({ totalMiners: 1, totalHashRate: 10, blockHeight: 100 });
    return jsonResponse({
      workers: [{ name: "bitaxe", hashRate: 10, bestDifficulty: 1, lastSeen: "2026-12-03T19:39:50.000Z" }],
    });
  }, {
    async poolStats() {
      return { paused: true, minerCount: "1", activeMinerCount: "1", totalHashrateHs: "10", asOf: null };
    },
  });
  try {
    await paused.app.cycle({ submit: true });
    assert.equal(paused.submitted.length, 0);
    assert.match(paused.app.status().lastPush.message, /paused/);
  } finally {
    await rm(paused.dataDir, { recursive: true, force: true });
  }
});

test("an empty pool does not call the canister", async () => {
  const empty = await boot(async (url) => {
    if (url.endsWith("/pool")) return jsonResponse({ totalMiners: 0, totalHashRate: 0, blockHeight: 100 });
    return jsonResponse({ workers: [] });
  });
  try {
    await empty.app.cycle({ submit: true });
    assert.equal(empty.submitted.length, 0);
    assert.match(empty.app.status().lastPush.message, /no miners connected/);
  } finally {
    await rm(empty.dataDir, { recursive: true, force: true });
  }

  const unread = await boot(async (url) => {
    if (url.endsWith("/pool")) return jsonResponse({ totalMiners: 2, totalHashRate: 50, blockHeight: 100 });
    return jsonResponse({ workers: [] });
  });
  try {
    await unread.app.cycle({ submit: true });
    assert.equal(unread.submitted.length, 0);
    assert.match(unread.app.status().lastPush.message, /none of them could be read/);
  } finally {
    await rm(unread.dataDir, { recursive: true, force: true });
  }
});

test("status and widget respond without any settings", async () => {
  const { app, dataDir } = await boot(async () => {
    return jsonResponse({ totalMiners: 0, totalHashRate: 0, blockHeight: 100, workers: [] });
  });
  const server = await app.listen(0, "127.0.0.1");
  const { port } = server.address();
  try {
    const status = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    assert.equal(status.config.intervalSeconds, 60);
    assert.equal(status.config.enabled, true);
    assert.equal(status.config.addresses, undefined);
    const widget = await (await fetch(`http://127.0.0.1:${port}/widget`)).json();
    assert.equal(widget.type, "four-stats");
    assert.equal(widget.items.length, 4);
    assert.equal(widget.items[2].text, "Waiting");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});
