import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanisterClient } from "./canister.js";
import { ConfigError, loadConfig, normalizeConfig, saveConfig } from "./config.js";
import { createDiscovery, devicesFor } from "./discover.js";
import { formatHashrate } from "./format.js";
import { loadIdentity } from "./identity.js";
import { buildBlocks } from "./blocks.js";
import { readPool } from "./pool.js";
import { rebootDevice } from "./reboot.js";
import { buildReports, chunkReports } from "./reports.js";

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const files = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/favicon.svg": ["favicon.svg", "image/svg+xml"],
  "/favicon-32.png": ["favicon-32.png", "image/png"],
  "/apple-touch-icon.png": ["apple-touch-icon.png", "image/png"],
};

async function rebootAll(devices, reboot, fetchImpl) {
  if (!devices.length) return { ok: false, reason: "No local miner matched this worker." };
  let restarted = 0;
  for (const device of devices) {
    const outcome = await reboot(device, { fetchImpl });
    if (!outcome.ok) {
      const prefix = devices.length > 1 ? `Rebooted ${restarted} of ${devices.length}. ` : "";
      return { ok: false, reason: `${prefix}${outcome.reason}` };
    }
    restarted += 1;
  }
  return { ok: true };
}

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export async function createApp({ dataDir, env = process.env, fetchImpl = fetch, now = () => Date.now(), canister = null, poolDbPath = null, scan = null, reboot = rebootDevice } = {}) {
  const dbPath = poolDbPath ?? String(env.POOL_DB ?? "").trim();
  const loaded = await loadConfig(dataDir, env);
  const identityState = await loadIdentity(dataDir, env);
  const state = {
    config: loaded.config,
    configError: loaded.error,
    principal: identityState.principal,
    identityError: identityState.error,
    pool: { ok: null, error: null, totalMiners: null, totalHashRate: null, blockHeight: null, checkedAt: null },
    canister: { ok: null, paused: null, error: null, checkedAt: null },
    miners: [],
    blocks: [],
    addressErrors: [],
    lastPush: null,
    pushing: false,
    nextPushAt: null,
    devices: {},
    lastIntent: null,
  };

  const discovery = createDiscovery({ dataDir, fetchImpl, env, scan, now });
  await discovery.load();
  state.devices = discovery.matches();

  let client = canister;
  let clientError = null;
  if (!client && identityState.identity && !loaded.error) {
    try {
      client = await createCanisterClient({
        identity: identityState.identity,
        canisterId: state.config.canisterId,
        host: state.config.icHost,
        fetchImpl,
      });
    } catch (error) {
      clientError = error instanceof Error ? error.message : String(error);
      state.canister = { ok: false, paused: null, error: clientError, checkedAt: new Date(now()).toISOString() };
    }
  }
  if (client) await syncControllers();


  let running = false;
  let stopped = false;
  let lastCycleAt = 0;
  let wake = null;

  async function rebuildClient() {
    if (canister || !identityState.identity) return;
    client = await createCanisterClient({
      identity: identityState.identity,
      canisterId: state.config.canisterId,
      host: state.config.icHost,
      fetchImpl,
    });
    clientError = null;
    await syncControllers();
  }

  async function syncControllers() {
    if (!client?.setControllers) return;
    try {
      const result = await client.setControllers(state.config.controllers ?? []);
      if (!result.ok) log(result.message || "Could not save paired principals on the canister.");
    } catch (error) {
      log(`Could not save paired principals. ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function refreshDevices({ force = false } = {}) {
    if (!(state.config.controllers ?? []).length) {
      state.devices = discovery.matches();
      return;
    }
    try {
      state.devices = await discovery.refresh(state.miners, { force });
    } catch (error) {
      log(`Miner discovery failed. ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function handleIntents() {
    if (!client?.pullIntents || !client?.ackIntent) return;
    if (!(state.config.controllers ?? []).length) return;
    let intents;
    try {
      intents = await client.pullIntents();
    } catch (error) {
      log(`Could not read reboot requests. ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!intents.length) return;
    await refreshDevices();
    for (const intent of intents) {
      let devices = discovery.matchFor(intent.btcAddress, intent.name);
      if (!devices.length) {
        await refreshDevices({ force: true });
        devices = discovery.matchFor(intent.btcAddress, intent.name);
      }
      const outcome = await rebootAll(devices, reboot, fetchImpl);
      try {
        await client.ackIntent(intent.id, outcome.ok ? { ok: true } : { ok: false, reason: outcome.reason });
      } catch (error) {
        log(`Could not ack reboot ${intent.id}. ${error instanceof Error ? error.message : String(error)}`);
      }
      state.lastIntent = {
        id: String(intent.id),
        name: intent.name,
        ok: Boolean(outcome.ok),
        reason: outcome.ok ? null : outcome.reason,
        at: new Date(now()).toISOString(),
      };
      log(outcome.ok ? `Rebooted ${intent.name}.` : `Could not reboot ${intent.name}. ${outcome.reason}`);
    }
  }

  async function cycle({ submit }) {
    if (running) {
      const error = new Error("A push is already running.");
      error.status = 409;
      throw error;
    }
    running = true;
    state.pushing = true;
    const stamp = new Date(now()).toISOString();
    try {
      await observePool(stamp);
      await observeCanister(stamp);
      if (submit) await push(stamp);
      await refreshDevices();
      await handleIntents();
    } finally {
      running = false;
      state.pushing = false;
      lastCycleAt = now();
    }
  }

  async function observePool(stamp) {
    try {
      const pool = await readPool({
        poolApiUrl: state.config.poolApiUrl,
        dbPath,
        fetchImpl,
      });
      const built = buildReports({ workers: pool.workers, nowMs: now() });
      const found = buildBlocks({ blocks: pool.blocks });
      state.pool = {
        ok: true,
        error: null,
        totalMiners: pool.totalMiners,
        totalHashRate: pool.totalHashRate,
        blockHeight: pool.blockHeight,
        checkedAt: stamp,
      };
      state.addressErrors = pool.addressErrors;
      state.miners = built.miners;
      state.reports = built.reports;
      state.blocks = found.rows;
      state.blockReports = found.blocks;
    } catch (error) {
      state.pool = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        totalMiners: null,
        totalHashRate: null,
        blockHeight: null,
        checkedAt: stamp,
      };
      state.addressErrors = [];
      state.miners = [];
      state.reports = [];
      state.blocks = [];
      state.blockReports = [];
    }
  }

  async function observeCanister(stamp) {
    if (!client) {
      state.canister = {
        ok: false,
        paused: null,
        error: state.identityError || clientError || "There is no identity to call the canister with.",
        checkedAt: stamp,
      };
      return;
    }
    try {
      const stats = await client.poolStats();
      state.canister = { ok: true, paused: stats.paused, error: null, checkedAt: stamp, ...stats };
    } catch (error) {
      state.canister = {
        ok: false,
        paused: null,
        error: error instanceof Error ? error.message : String(error),
        checkedAt: stamp,
      };
    }
  }

  async function push(stamp) {
    if (state.identityError || !client) {
      record("error", state.identityError || "There is no identity to call the canister with.", stamp);
      return;
    }
    if (!state.pool.ok) {
      record("skipped", state.pool.error, stamp);
      return;
    }
    const idle = idleReason();
    if (idle) {
      record("skipped", idle, stamp);
      return;
    }
    if (state.canister.ok && state.canister.paused) {
      record("skipped", "An admin has paused the Persepolis canister. Pushes are refused until it is resumed.", stamp);
      return;
    }

    const reports = state.reports ?? [];
    const blockReports = state.blockReports ?? [];
    if (reports.length === 0 && blockReports.length === 0) {
      record("skipped", idleReason(), stamp);
      return;
    }

    let accepted = 0;
    let at = null;
    if (reports.length > 0) {
      for (const chunk of chunkReports(reports)) {
        let result;
        try {
          result = await client.submitReports(chunk);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          record("error", accepted > 0
            ? `Sent ${plural(accepted, "miner")}, then the Internet Computer call failed. ${message}`
            : `The Internet Computer call failed. ${message}`, stamp, accepted, at);
          return;
        }
        if (!result.ok) {
          record("error", accepted > 0 ? `Sent ${plural(accepted, "miner")}, then the canister rejected the rest. ${result.message}` : result.message, stamp, accepted, at);
          return;
        }
        accepted += result.accepted;
        at = result.at ?? at;
      }
    }

    const found = await sendBlocks(blockReports);
    if (!found.ok) {
      const lead = accepted > 0 ? `Sent ${plural(accepted, "miner")}, then the block push failed. ` : "";
      record("error", `${lead}${found.message}`, stamp, accepted, at, found.accepted);
      return;
    }
    if (found.at) at = found.at;

    await readBack();
    const summary = pushSummary(accepted, found.accepted);
    const extra = found.dropped.map((item) => item.message).filter(Boolean);
    const note = extra.length === 0 ? "" : ` ${extra[0]}`;
    const saved = accepted > 0 || found.accepted > 0;
    record(saved ? "ok" : "skipped", `${summary ?? "Nothing was saved."}${note}`, stamp, accepted, at, found.accepted);
  }

  async function sendBlocks(blocks) {
    let accepted = 0;
    let at = null;
    const dropped = [];
    for (const chunk of chunkReports(blocks)) {
      let pending = chunk.slice();
      while (pending.length > 0) {
        let result;
        try {
          result = await client.submitBlocks(pending);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            ok: false,
            accepted,
            at,
            dropped,
            message: `The Internet Computer call failed. ${message}`,
          };
        }
        if (result.ok) {
          accepted += result.accepted;
          at = result.at ?? at;
          break;
        }
        const index = result.dropIndex;
        if (!Number.isInteger(index) || index < 0 || index >= pending.length) {
          return { ok: false, accepted, at, dropped, message: result.message };
        }
        dropped.push({ ...pending[index], message: result.message });
        pending = pending.filter((_, item) => item !== index);
      }
    }
    return { ok: true, accepted, at, dropped, message: null };
  }

  async function readBack() {
    for (const miner of state.miners) {
      if (miner.state !== "included") continue;
      try {
        const seen = await client.getMiner(miner.btcAddress, miner.name);
        miner.canister = seen
          ? {
            active: seen.active,
            paused: seen.paused,
            lastSeen: seen.lastSeen,
            ownerMatches: seen.owner === state.principal,
          }
          : { missing: true };
      } catch {
        miner.canister = null;
      }
    }
  }

  function pushSummary(minersAccepted, blocksAccepted) {
    const parts = [];
    if (minersAccepted > 0) parts.push(plural(minersAccepted, "miner"));
    if (blocksAccepted > 0) parts.push(plural(blocksAccepted, "block"));
    return parts.length === 0 ? null : `Pushed ${parts.join(" and ")}.`;
  }

  function idleReason() {
    if ((state.reports ?? []).length > 0 || (state.blockReports ?? []).length > 0) return null;
    const quiet = state.miners.filter((miner) => miner.state === "quiet").length;
    const skipped = state.miners.filter((miner) => miner.state === "skipped").length;
    const failed = state.addressErrors.length;
    if (quiet > 0) {
      return `${plural(quiet, "miner")} ${quiet === 1 ? "is" : "are"} listed, but none have been seen in the last 3 minutes, so nothing was pushed.`;
    }
    if (skipped > 0) return "Miners were found, but none could be pushed. The list says why.";
    if (failed > 0) return state.addressErrors.map((item) => `${item.address}: ${item.message}`).join(" ");
    const seen = state.pool.totalMiners;
    if (seen > 0) {
      return `Public Pool sees ${plural(seen, "miner")}, but none of them could be read.`;
    }
    return "Public Pool has no miners connected, so nothing was pushed.";
  }

  function record(outcome, message, at, accepted = null, canisterAt = null, blocks = null) {
    state.lastPush = { outcome, message, at, accepted, canisterAt, blocks };
    log(message);
  }

  function status() {
    return {
      principal: state.principal,
      identityError: state.identityError,
      configError: state.configError,
      config: state.config,
      pool: state.pool,
      canister: {
        ok: state.canister.ok,
        paused: state.canister.paused,
        error: state.canister.error,
        checkedAt: state.canister.checkedAt,
      },
      miners: state.miners,
      blocks: state.blocks,
      addressErrors: state.addressErrors,
      lastPush: state.lastPush,
      pushing: state.pushing,
      nextPushAt: state.config.enabled ? state.nextPushAt : null,
      controllers: state.config.controllers ?? [],
      devices: state.miners.map((miner) => ({
        btcAddress: miner.btcAddress,
        name: miner.name,
        matched: devicesFor(state.devices, miner.btcAddress, miner.name).length > 0,
      })),
      lastIntent: state.lastIntent,
    };
  }

  function widget() {
    const included = state.miners.filter((miner) => miner.state === "included");
    const hashrate = formatHashrate(included.reduce((sum, miner) => sum + Number(miner.hashrateHs || 0), 0));
    const poolText = state.pool.ok == null ? "Waiting" : state.pool.ok ? "Connected" : "No";
    const last = state.lastPush;
    const lastText = !last ? "Waiting" : last.outcome === "ok" ? "Sent" : last.outcome === "error" ? "Failed" : "Waiting";
    const poolDetail = state.pool.totalMiners == null ? "Public Pool" : `${state.pool.totalMiners} online`;
    const pushParts = [];
    if (last?.accepted) pushParts.push(plural(last.accepted, "miner"));
    if (last?.blocks) pushParts.push(plural(last.blocks, "block"));
    const pushDetail = last?.outcome === "ok"
      ? (pushParts.join(", ") || "nothing due")
      : last?.outcome === "error" ? "not sent" : "nothing due";
    return {
      type: "four-stats",
      refresh: "30s",
      link: "",
      items: [
        { title: "Miners", text: String(included.length), subtext: "active" },
        { title: "Hashrate", text: hashrate.text, subtext: hashrate.unit },
        { title: "Pool", text: poolText, subtext: state.pool.ok ? poolDetail : "retrying" },
        { title: "Last push", text: lastText, subtext: pushDetail },
      ],
    };
  }

  async function updateConfig(input) {
    const next = normalizeConfig(input, state.config);
    const changedCanister = next.canisterId !== state.config.canisterId || next.icHost !== state.config.icHost;
    const changedPool = next.poolApiUrl !== state.config.poolApiUrl;
    state.config = next;
    state.configError = null;
    await saveConfig(dataDir, next);
    if (changedCanister) await rebuildClient();
    if (changedPool) await observePool(new Date(now()).toISOString());
    await syncControllers();
    return next;
  }

  async function updateControllers(controllers) {
    return updateConfig({ ...state.config, controllers });
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://app.local");
    try {
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
      if (req.method === "GET" && url.pathname === "/widget") return send(res, 200, widget());
      if (req.method === "GET" && url.pathname === "/api/status") return send(res, 200, status());
      if (req.method === "PUT" && url.pathname === "/api/config") {
        const next = await updateConfig(await readJson(req));
        return send(res, 200, { config: next, status: status() });
      }
      if (req.method === "PUT" && url.pathname === "/api/controllers") {
        const body = await readJson(req);
        const next = await updateControllers(body.controllers);
        return send(res, 200, { config: next, status: status() });
      }
      if (req.method === "POST" && url.pathname === "/api/push") {
        await cycle({ submit: true });
        return send(res, 200, status());
      }
      if (req.method === "GET" && files[url.pathname]) return sendFile(res, url.pathname);
      send(res, 404, { error: "Not found." });
    } catch (error) {
      const statusCode = error instanceof ConfigError ? 400 : error.status ?? 500;
      const message = error instanceof Error ? error.message : String(error);
      if (statusCode === 500) log(`request failed: ${message}`);
      send(res, statusCode, { error: message });
    }
  }

  async function loop() {
    while (!stopped) {
      const interval = state.config.intervalSeconds * 1000;
      const due = lastCycleAt === 0 || now() - lastCycleAt >= interval;
      if (due) {
        try {
          await cycle({ submit: state.config.enabled });
        } catch (error) {
          log(`cycle failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const wait = Math.max(1000, interval - Math.max(0, now() - lastCycleAt));
      state.nextPushAt = state.config.enabled ? new Date(now() + wait).toISOString() : null;
      await sleep(wait);
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(finish, ms);
      wake = () => {
        clearTimeout(timer);
        finish();
      };
      function finish() {
        wake = null;
        resolve();
      }
    });
  }

  function stop() {
    stopped = true;
    if (wake) wake();
  }

  return { state, cycle, handle, status, stop, loop, listen: listenWith(handle) };
}

function listenWith(handle) {
  return (port, host) => new Promise((resolve) => {
    const server = createServer((req, res) => {
      handle(req, res).catch((error) => {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      });
    });
    server.listen(port, host, () => resolve(server));
  });
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function sendFile(res, pathname) {
  const [name, type] = files[pathname];
  const body = await readFile(join(publicDir, name));
  res.writeHead(200, {
    "content-type": type,
    "cache-control": "no-store",
    "content-length": body.length,
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65_536) throw new ConfigError("The request is too large.");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ConfigError("The request was not JSON.");
  }
}
