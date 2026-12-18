import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { connect } from "node:net";
import { join } from "node:path";

const PROBE_MS = 700;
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

function cgminerRequest(ip, command) {
  return new Promise((resolve) => {
    const socket = connect({ host: ip, port: 4028 });
    const chunks = [];
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, PROBE_MS);
    socket.on("connect", () => {
      socket.write(JSON.stringify({ command }));
    });
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      if (!chunks.length) {
        resolve(null);
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8").replace(/\0/g, "").trim();
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve(null);
      }
    });
  });
}

async function probeCgminer(ip) {
  const version = await cgminerRequest(ip, "version");
  if (!version) return null;
  const pools = await cgminerRequest(ip, "pools");
  const pool = Array.isArray(pools?.POOLS) ? pools.POOLS.find((item) => item?.User) : null;
  return {
    kind: "cgminer",
    ip,
    stratumUser: typeof pool?.User === "string" ? pool.User : "",
    hostname: "",
  };
}

function labelsFor(device) {
  const labels = new Set();
  const user = String(device.stratumUser ?? "").trim();
  if (user) {
    labels.add(user.toLowerCase());
    const dot = user.lastIndexOf(".");
    if (dot >= 0 && dot < user.length - 1) labels.add(user.slice(dot + 1).toLowerCase());
  }
  const hostname = String(device.hostname ?? "").trim();
  if (hostname) labels.add(hostname.toLowerCase());
  return labels;
}

export function matchDevices(workers, devices) {
  const matches = {};
  const used = new Set();
  for (const worker of workers) {
    const wanted = new Set([
      `${worker.btcAddress}.${worker.name}`.toLowerCase(),
      String(worker.name ?? "").toLowerCase(),
    ]);
    const hits = devices.filter((device) => {
      if (used.has(device.ip)) return false;
      const labels = labelsFor(device);
      for (const label of labels) {
        if (wanted.has(label)) return true;
      }
      return false;
    });
    if (hits.length === 1) {
      used.add(hits[0].ip);
      matches[deviceKey(worker.btcAddress, worker.name)] = {
        kind: hits[0].kind,
        ip: hits[0].ip,
      };
    }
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
  let cache = { scannedAt: 0, matches: {} };
  let scanning = null;

  async function load() {
    try {
      cache = JSON.parse(await readFile(join(dataDir, "devices.json"), "utf8"));
      if (!cache || typeof cache !== "object") cache = { scannedAt: 0, matches: {} };
      cache.matches = cache.matches && typeof cache.matches === "object" ? cache.matches : {};
    } catch {
      cache = { scannedAt: 0, matches: {} };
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
    if (!force && cache.scannedAt && now() - cache.scannedAt < SCAN_EVERY_MS) {
      return cache.matches;
    }
    scanning = (async () => {
      const devices = scan ? await scan() : await scanLan({ fetchImpl, env });
      cache = {
        scannedAt: now(),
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
      return cache.matches[deviceKey(btcAddress, name)] ?? null;
    },
  };
}
