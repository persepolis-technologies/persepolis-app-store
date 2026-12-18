import { canonicalAddress } from "./btcAddress.js";
import { errorChain, explainNetworkError } from "./format.js";
import { addressesOf, listClients } from "./poolDb.js";

const TIMEOUT_MS = 8_000;
const NAME = /^[A-Za-z0-9._:-]+$/;
const MAX_NAME = 64;

// Public Pool labels a miner that did not set a worker name as "worker".
// Its own pages call that miner by the device, which is the user agent.
export function deviceName(userAgent) {
  if (typeof userAgent !== "string") return null;
  let text = userAgent.trim();
  if (text.length === 0 || text.toLowerCase() === "unknown") return null;
  if (/bosminer|bOS|Braiins/i.test(text)) text = "BraiinsOS";
  else if (text.toLowerCase().includes("cpuminer")) text = "cpuminer";
  else text = text.split(" ")[0].split("/")[0];
  text = text.replace(/[^A-Za-z0-9._:-]/g, "");
  if (text.length > MAX_NAME) text = text.slice(0, MAX_NAME);
  if (text.length === 0 || text === "worker" || !NAME.test(text)) return null;
  return text;
}

export function minerName(stratumName, userAgent) {
  const name = typeof stratumName === "string" ? stratumName.trim() : "";
  if (name !== "worker") return name;
  return deviceName(userAgent) ?? name;
}

function indexClients(clients) {
  const byKey = new Map();
  const bySession = new Map();
  const byName = new Map();
  const seen = new Set();
  for (const client of clients) {
    const sessionId = client.sessionId ?? "";
    const id = `${client.address}\n${client.name}\n${sessionId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    byKey.set(id, client);
    if (sessionId && !bySession.has(`${client.address}\n${sessionId}`)) {
      bySession.set(`${client.address}\n${sessionId}`, client);
    }
    const nameKey = `${client.address}\n${client.name}`;
    const named = byName.get(nameKey);
    if (named) named.push(client);
    else byName.set(nameKey, [client]);
  }
  return { byKey, bySession, byName };
}

function withDevice(worker, index) {
  const sessionId = worker.sessionId == null ? "" : String(worker.sessionId).trim();
  const exact = index.byKey.get(`${worker.btcAddress}\n${worker.name}\n${sessionId}`);
  const bySession = sessionId ? index.bySession.get(`${worker.btcAddress}\n${sessionId}`) : null;
  let client = exact ?? bySession ?? null;
  if (!client) {
    const named = index.byName.get(`${worker.btcAddress}\n${worker.name}`);
    if (named?.length === 1) client = named[0];
  }
  const userAgent = worker.userAgent ?? client?.userAgent ?? null;
  return {
    ...worker,
    userAgent,
    // Public Pool's worker name is what the miner itself reports. The display
    // name below can replace the default "worker" with the device name.
    stratumName: worker.name,
    name: minerName(worker.name, userAgent),
  };
}

function blockOf(raw) {
  return {
    height: raw?.height ?? null,
    btcAddress: raw?.minerAddress ?? raw?.miner_address ?? raw?.address ?? "",
    name: raw?.worker ?? raw?.name ?? "",
    sessionId: raw?.sessionId ?? raw?.session_id ?? null,
  };
}

function nameBlock(block, index) {
  const address = canonicalAddress(block.btcAddress);
  if (!address) return block;
  const named = withDevice({
    btcAddress: address,
    name: block.name,
    sessionId: block.sessionId,
    userAgent: null,
  }, index);
  return { ...block, name: named.name };
}

function workerOf(address, raw) {
  return {
    btcAddress: address,
    name: raw?.name ?? raw?.clientName ?? "",
    sessionId: raw?.sessionId ?? raw?.session_id ?? null,
    bestDifficulty: raw?.bestDifficulty ?? raw?.best_difficulty ?? 0,
    hashRate: raw?.hashRate ?? raw?.hash_rate ?? 0,
    startTime: raw?.startTime ?? raw?.start_time ?? null,
    lastSeen: raw?.lastSeen ?? raw?.last_seen ?? raw?.updatedAt ?? null,
    userAgent: raw?.userAgent ?? raw?.user_agent ?? null,
  };
}

async function getJson(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const chain = errorChain(error);
    const aborted = error?.name === "TimeoutError" || error?.name === "AbortError" || /TimeoutError|AbortError/.test(chain);
    throw new Error(explainNetworkError(aborted ? new Error(`timed out ${chain}`) : error, "Public Pool"));
  }
  if (!response.ok) {
    throw new Error(`Public Pool returned HTTP ${response.status} for ${url}.`);
  }
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Public Pool did not return JSON. The URL may point at the web page rather than the API.");
  }
}

export async function readPool({ poolApiUrl, dbPath, fetchImpl = fetch }) {
  const base = poolApiUrl.replace(/\/+$/, "");
  const pool = await getJson(fetchImpl, `${base}/pool`);
  const clients = await listClients(dbPath);
  const history = await listClients(dbPath, { includeDeleted: true });
  const addresses = addressesOf(clients);
  const devices = indexClients([...clients, ...history]);
  const workers = [];
  const addressErrors = [];

  for (const address of addresses) {
    let body;
    try {
      body = await getJson(fetchImpl, `${base}/client/${encodeURIComponent(address)}`);
    } catch (error) {
      addressErrors.push({ address, message: error.message });
      continue;
    }
    const list = Array.isArray(body?.workers) ? body.workers : [];
    if (!Array.isArray(body?.workers)) {
      addressErrors.push({ address, message: "Public Pool's client response did not include a worker list." });
      continue;
    }
    for (const raw of list) workers.push(withDevice(workerOf(address, raw), devices));
  }

  const totalMiners = Number(pool?.totalMiners);
  const totalHashRate = Number(pool?.totalHashRate);
  return {
    totalMiners: Number.isFinite(totalMiners) ? totalMiners : null,
    totalHashRate: Number.isFinite(totalHashRate) ? totalHashRate : null,
    blockHeight: Number.isFinite(Number(pool?.blockHeight)) ? Number(pool.blockHeight) : null,
    workers,
    addressErrors,
    blocks: Array.isArray(pool?.blocksFound) ? pool.blocksFound.map((raw) => nameBlock(blockOf(raw), devices)) : [],
  };
}
