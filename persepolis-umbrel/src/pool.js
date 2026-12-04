import { errorChain, explainNetworkError } from "./format.js";
import { listAddresses } from "./poolDb.js";

const TIMEOUT_MS = 8_000;

function blockOf(raw) {
  return {
    height: raw?.height ?? null,
    btcAddress: raw?.minerAddress ?? raw?.miner_address ?? raw?.address ?? "",
    name: raw?.worker ?? raw?.name ?? "",
    sessionId: raw?.sessionId ?? raw?.session_id ?? null,
  };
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
  const addresses = await listAddresses(dbPath);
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
    for (const raw of list) workers.push(workerOf(address, raw));
  }

  const totalMiners = Number(pool?.totalMiners);
  const totalHashRate = Number(pool?.totalHashRate);
  return {
    totalMiners: Number.isFinite(totalMiners) ? totalMiners : null,
    totalHashRate: Number.isFinite(totalHashRate) ? totalHashRate : null,
    blockHeight: Number.isFinite(Number(pool?.blockHeight)) ? Number(pool.blockHeight) : null,
    workers,
    addressErrors,
    blocks: Array.isArray(pool?.blocksFound) ? pool.blocksFound.map(blockOf) : [],
  };
}
