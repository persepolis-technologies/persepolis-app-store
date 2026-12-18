import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { connect } from "node:net";
import { join } from "node:path";

const PROBE_MS = 1_500;
const CONCURRENCY = 32;
const SCAN_EVERY_MS = 10 * 60_000;

export function deviceKey(btcAddress, name) {
  return `${btcAddress}\n${name}`;
}

function ipv4Parts(ip) {
  const parts = String(ip).split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts;
}

function isPrivate(ip) {
  const parts = ipv4Parts(ip);
  if (!parts) return false;
  if (parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

function isDockerish(ip) {
  const parts = ipv4Parts(ip);
  if (!parts) return false;
  // Docker bridges, including Umbrel's 10.21.0.0/16.
  if (parts[0] === 10 && parts[1] === 21) return true;
  return parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

function slash24(ip) {
  const parts = ipv4Parts(ip);
  if (!parts) return null;
  return `${parts[0]}.${parts[1]}.${parts[2]}`;
}

function hostsOf(prefix) {
  const hosts = [];
  for (let host = 1; host <= 254; host += 1) hosts.push(`${prefix}.${host}`);
  return hosts;
}

function parseCidr(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?$/);
  if (!match) return null;
  const ip = match[1];
  const bits = match[2] == null ? 24 : Number(match[2]);
  if (!isPrivate(ip) || bits !== 24) return null;
  return slash24(ip);
}

async function defaultGateway() {
  try {
    const text = await readFile("/proc/net/route", "utf8");
    for (const line of text.split("\n").slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols[1] !== "00000000" || !cols[2]) continue;
      const hex = cols[2];
      if (hex.length !== 8) continue;
      const ip = [6, 4, 2, 0].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)).join(".");
      if (isPrivate(ip)) return ip;
    }
  } catch {
    return null;
  }
  return null;
}

export async function lanPrefixes(env = process.env) {
  const override = String(env.LAN_CIDRS ?? "")
    .split(",")
    .map(parseCidr)
    .filter(Boolean);
  if (override.length) return [...new Set(override)];

  const prefixes = new Set();
  try {
    for (const entries of Object.values(networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family !== "IPv4" && entry.family !== 4) continue;
        if (entry.internal || !isPrivate(entry.address)) continue;
        const prefix = slash24(entry.address);
        if (prefix) prefixes.add(prefix);
      }
    }
  } catch {
    // Some sandboxes refuse interface listing. Gateway and LAN_CIDRS still work.
  }
  const gateway = await defaultGateway();
  if (gateway) {
    const prefix = slash24(gateway);
    if (prefix) prefixes.add(prefix);
  }

  return [...prefixes].filter((prefix) => !isDockerish(`${prefix}.1`));
}

async function mapPool(items, limit, worker) {
  const results = [];
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      const value = await worker(items[index]);
      if (value) results.push(value);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

async function probeBitaxe(ip, fetchImpl) {
  try {
    const response = await fetchImpl(`http://${ip}/api/system/info`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(PROBE_MS),
    });
    if (!response.ok) return null;
    const info = await response.json();
    if (!info || typeof info !== "object") return null;
    if (info.hashRate == null && info.ASICModel == null && info.hostname == null && info.stratumUser == null) {
      return null;
    }
    return {
      kind: "bitaxe",
      ip,
      stratumUser: typeof info.stratumUser === "string" ? info.stratumUser : "",
      hostname: typeof info.hostname === "string" ? info.hostname : "",
    };
  } catch {
    return null;
  }
}

function parseCgminer(text) {
  const cleaned = String(text ?? "").replace(/\0/g, "").trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function cgminerRequest(ip, command) {
  return new Promise((resolve) => {
    const socket = connect({ host: ip, port: 4028 });
    const chunks = [];
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish(parseCgminer(Buffer.concat(chunks).toString("utf8")));
    }, PROBE_MS);
    socket.on("connect", () => {
      socket.write(JSON.stringify({ command }));
    });
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      // cgminer ends the reply with a null byte and may leave the socket open.
      if (text.includes("\0") || parseCgminer(text)) finish(parseCgminer(text));
    });
    socket.on("error", () => finish(null));
    socket.on("close", () => finish(parseCgminer(Buffer.concat(chunks).toString("utf8"))));
  });
}

function poolUser(pools) {
  if (!Array.isArray(pools?.POOLS)) return "";
  const alive = pools.POOLS.find((item) => item?.User && item.Status === "Alive");
  const named = alive ?? pools.POOLS.find((item) => item?.User);
  return typeof named?.User === "string" ? named.User : "";
}

async function probeCgminer(ip) {
  const version = await cgminerRequest(ip, "version");
  if (!version) return null;
  const pools = await cgminerRequest(ip, "pools");
  return {
    kind: "cgminer",
    ip,
    stratumUser: poolUser(pools),
    hostname: "",
  };
}

function loginNames(worker) {
  const names = new Set();
  for (const name of [worker.stratumName, ...(worker.stratumNames ?? []), worker.name]) {
    const text = String(name ?? "").trim().toLowerCase();
    if (text) names.add(text);
  }
  return names;
}

function belongsTo(worker, device, workersOnAddress) {
  const names = loginNames(worker);
  const address = String(worker.btcAddress ?? "").trim().toLowerCase();
  const user = String(device.stratumUser ?? "").trim().toLowerCase();
  if (user) {
    if (names.has(user)) return true;
    // Some miners, including Avalon, log in with only the Bitcoin address.
    // Public Pool then names that worker "worker".
    if (address && user === address) return names.has("worker") || workersOnAddress === 1;
    if (address && user.startsWith(`${address}.`) && names.has(user.slice(address.length + 1))) return true;
    return false;
  }
  const hostname = String(device.hostname ?? "").trim().toLowerCase();
  return Boolean(hostname && names.has(hostname));
}

function preferredKind(worker) {
  const agent = String(worker.userAgent ?? "").toLowerCase();
  const name = String(worker.name ?? "").toLowerCase();
  if (agent.includes("bitaxe") || agent.includes("axeos") || name === "bitaxe") return "bitaxe";
  if (agent.includes("cgminer") || name === "cgminer") return "cgminer";
  return null;
}

export function devicesFor(matches, btcAddress, name) {
  const value = matches?.[deviceKey(btcAddress, name)];
  if (Array.isArray(value)) return value;
  if (value?.ip) return [value];
  return [];
}

export function matchDevices(workers, devices) {
  const matches = {};
  const used = new Set();
  const counts = new Map();
  for (const worker of workers) {
    const address = String(worker.btcAddress ?? "").trim().toLowerCase();
    counts.set(address, (counts.get(address) ?? 0) + 1);
  }
  for (const worker of workers) {
    const address = String(worker.btcAddress ?? "").trim().toLowerCase();
    let hits = devices.filter((device) => !used.has(device.ip) && belongsTo(worker, device, counts.get(address) ?? 0));
    // Two miners can both use the default stratum name "worker". The device
    // kind then separates a Bitaxe from a cgminer.
    const kind = preferredKind(worker);
    if (kind && hits.some((device) => device.kind !== kind)) {
      hits = hits.filter((device) => device.kind === kind);
    }
    if (!hits.length) continue;
    for (const device of hits) used.add(device.ip);
    matches[deviceKey(worker.btcAddress, worker.name)] = hits.map((device) => ({
      kind: device.kind,
      ip: device.ip,
    }));
  }
  return matches;
}

export async function scanLan({ fetchImpl = fetch, env = process.env, prefixes = null } = {}) {
  const nets = prefixes ?? (await lanPrefixes(env));
  const hosts = nets.flatMap(hostsOf);
  const found = await mapPool(hosts, CONCURRENCY, async (ip) => {
    const bitaxe = await probeBitaxe(ip, fetchImpl);
    if (bitaxe) return bitaxe;
    return probeCgminer(ip);
  });
  return found;
}

export function createDiscovery({
  dataDir,
  fetchImpl = fetch,
  env = process.env,
  scan = null,
  now = () => Date.now(),
} = {}) {
  let cache = { scannedAt: 0, devices: null, matches: {} };
  let scanning = null;

  async function load() {
    try {
      cache = JSON.parse(await readFile(join(dataDir, "devices.json"), "utf8"));
      if (!cache || typeof cache !== "object") cache = { scannedAt: 0, devices: null, matches: {} };
      cache.matches = cache.matches && typeof cache.matches === "object" ? cache.matches : {};
      for (const [key, value] of Object.entries(cache.matches)) {
        cache.matches[key] = Array.isArray(value) ? value : value?.ip ? [value] : [];
      }
      // Older caches stored matches only. Scan again so a matching fix applies
      // without waiting for the previous result to expire.
      cache.devices = Array.isArray(cache.devices) ? cache.devices : null;
      if (!cache.devices) cache.scannedAt = 0;
    } catch {
      cache = { scannedAt: 0, devices: null, matches: {} };
    }
  }

  async function save() {
    const { writeFile, mkdir, rename } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    const path = join(dataDir, "devices.json");
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  }

  async function refresh(workers, { force = false } = {}) {
    if (scanning) return scanning;
    if (!force && cache.devices && cache.scannedAt && now() - cache.scannedAt < SCAN_EVERY_MS) {
      cache = { ...cache, matches: matchDevices(workers, cache.devices) };
      await save();
      return cache.matches;
    }
    scanning = (async () => {
      const devices = scan ? await scan() : await scanLan({ fetchImpl, env });
      cache = {
        scannedAt: now(),
        devices,
        matches: matchDevices(workers, devices),
      };
      await save();
      return cache.matches;
    })().finally(() => {
      scanning = null;
    });
    return scanning;
  }

  return {
    load,
    refresh,
    matches: () => cache.matches,
    matchFor(btcAddress, name) {
      return devicesFor(cache.matches, btcAddress, name);
    },
  };
}
