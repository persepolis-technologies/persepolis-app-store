import { canonicalAddress } from "./btcAddress.js";
import { formatHashrate } from "./format.js";

// Matches persepolis_app/src/limits.mo and src/lib/Validate.mo.
export const ACTIVE_WINDOW_MS = 180_000;
export const MAX_REPORTS = 100;
export const MAX_HASHRATE_HS = 10_000_000_000_000_000_000n;
export const MAX_BEST_DIFFICULTY = (1n << 128n) - 1n;
export const MIN_SESSION_STARTED_NS = 1_231_006_505_000_000_000n;
export const MAX_SESSION_SKEW_NS = 86_400_000_000_000n;
const IDENTITY = /^[A-Za-z0-9._:-]+$/;
const USER_AGENT = /^[A-Za-z0-9._:/\-+() ]+$/;

function floorNat(value) {
  if (typeof value === "bigint") return value > 0n ? value : 0n;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return 0n;
    if (value > Number.MAX_SAFE_INTEGER) return null;
    return BigInt(Math.floor(value));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+(\.\d+)?$/.test(trimmed)) return 0n;
    try {
      return BigInt(trimmed.split(".")[0]);
    } catch {
      return null;
    }
  }
  return 0n;
}

export function parseTimeMs(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  let text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)) {
    text = text.replace(" ", "T");
    if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) text += "Z";
  }
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
}

function sessionOpt(value, nowNs) {
  const ms = parseTimeMs(value);
  if (ms == null) return [];
  const ns = BigInt(ms) * 1_000_000n;
  if (ns < 0n || ns < MIN_SESSION_STARTED_NS) return [];
  if (ns > nowNs + MAX_SESSION_SKEW_NS) return [];
  return [ns];
}

// [] omits the field. null means the value is present and illegal.
function cleanOptional(value, max, pattern) {
  if (value == null) return [];
  const text = String(value).trim();
  if (text.length === 0) return [];
  if (text.length > max || !pattern.test(text)) return null;
  return [text];
}

function isActive(lastSeenMs, nowMs) {
  if (lastSeenMs == null) return false;
  if (lastSeenMs - nowMs > 60_000) return false;
  return nowMs - lastSeenMs <= ACTIVE_WINDOW_MS;
}

function view(group) {
  const hashrate = group.state === "included" ? group.pushHashrate : group.shownHashrate;
  const difficulty = group.state === "included" ? group.pushDifficulty : group.shownDifficulty;
  const formatted = formatHashrate(hashrate);
  return {
    btcAddress: group.btcAddress,
    name: group.name,
    hashrateHs: hashrate.toString(),
    hashrateLabel: formatted.label,
    bestDifficulty: difficulty.toString(),
    lastSeen: group.lastSeenMs == null ? null : new Date(group.lastSeenMs).toISOString(),
    sessions: group.sessions,
    state: group.state,
    reason: group.reason,
    stratumNames: group.stratumNames,
    userAgent: group.userAgent[0] ?? null,
    deviceCount: group.state === "included" ? group.activeSessions : group.sessions,
  };
}

function skippedRow(address, name, reason) {
  return {
    btcAddress: address,
    name,
    hashrateHs: "0",
    hashrateLabel: "0 H/s",
    bestDifficulty: "0",
    lastSeen: null,
    sessions: 1,
    state: "skipped",
    reason,
  };
}

/**
 * Turn Public Pool workers into canister reports.
 * Quiet workers and invalid figures stay out of the batch, so one of them
 * cannot cause the canister to reject every miner in the push.
 */
export function buildReports({ workers, nowMs }) {
  const nowNs = BigInt(nowMs) * 1_000_000n;
  const groups = new Map();
  const rejected = [];

  for (const worker of workers) {
    const address = canonicalAddress(worker.btcAddress);
    const name = typeof worker.name === "string" ? worker.name.trim() : "";
    if (!address) {
      rejected.push(skippedRow(String(worker.btcAddress ?? ""), name || "(no name)", "The Bitcoin address is not a mainnet address the canister accepts."));
      continue;
    }
    if (name.length === 0) {
      rejected.push(skippedRow(address, "(no name)", "Public Pool did not give this worker a name."));
      continue;
    }
    if (name.length > 64 || !IDENTITY.test(name)) {
      rejected.push(skippedRow(address, name, `Worker name “${name}” uses characters the canister rejects.`));
      continue;
    }

    const key = `${address}\n${name}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        btcAddress: address,
        name,
        sessions: 0,
        lastSeenMs: null,
        shownHashrate: 0n,
        shownDifficulty: 0n,
        pushHashrate: 0n,
        pushDifficulty: 0n,
        activeSessions: 0,
        sessionId: [],
        sessionStartedAt: [],
        userAgent: [],
        stratumNames: [],
        problem: null,
        pickedSeenMs: null,
      };
      groups.set(key, group);
    }

    group.sessions += 1;
    const stratumName = typeof worker.stratumName === "string" ? worker.stratumName.trim() : "";
    if (stratumName && !group.stratumNames.includes(stratumName)) group.stratumNames.push(stratumName);
    const lastSeenMs = parseTimeMs(worker.lastSeen);
    const hashrate = floorNat(worker.hashRate);
    const difficulty = floorNat(worker.bestDifficulty);
    if (lastSeenMs == null || group.lastSeenMs == null || lastSeenMs >= group.lastSeenMs) {
      group.lastSeenMs = lastSeenMs;
      group.shownHashrate = hashrate ?? 0n;
      group.shownDifficulty = difficulty ?? 0n;
    }
    if (!isActive(lastSeenMs, nowMs)) continue;

    group.activeSessions += 1;
    if (hashrate == null || hashrate > MAX_HASHRATE_HS) {
      group.problem = "Its hashrate is above 10 EH/s, so it was left out of the push.";
      continue;
    }
    if (difficulty == null || difficulty > MAX_BEST_DIFFICULTY) {
      group.problem = "Its best difficulty is above the canister limit, so it was left out of the push.";
      continue;
    }
    group.pushHashrate += hashrate;
    if (difficulty > group.pushDifficulty) group.pushDifficulty = difficulty;
    if (group.pickedSeenMs == null || lastSeenMs >= group.pickedSeenMs) {
      group.pickedSeenMs = lastSeenMs;
      const sessionId = cleanOptional(worker.sessionId, 32, IDENTITY);
      const userAgent = cleanOptional(worker.userAgent, 128, USER_AGENT);
      group.sessionId = sessionId ?? [];
      group.userAgent = userAgent ?? [];
      group.sessionStartedAt = sessionOpt(worker.startTime, nowNs);
    }
  }

  const miners = [];
  for (const group of groups.values()) {
    if (group.problem || group.pushHashrate > MAX_HASHRATE_HS) {
      group.state = "skipped";
      group.reason = group.problem ?? "The combined hashrate of its sessions is above 10 EH/s, so it was left out of the push.";
      miners.push({ ...view(group), report: null });
      continue;
    }
    if (group.activeSessions === 0) {
      group.state = "quiet";
      group.reason = group.lastSeenMs == null
        ? "Public Pool did not say when this worker was last seen, so it was not pushed."
        : "Not seen by Public Pool in the last 3 minutes, so it was not pushed.";
      miners.push({ ...view(group), report: null });
      continue;
    }
    group.state = "included";
    group.reason = null;
    miners.push({
      ...view(group),
      report: {
        btcAddress: group.btcAddress,
        name: group.name,
        hashrateHs: group.pushHashrate,
        bestDifficulty: group.pushDifficulty,
        userAgent: group.userAgent,
        sessionId: group.sessionId,
        sessionStartedAt: group.sessionStartedAt,
        deviceCount: [BigInt(group.activeSessions)],
      },
    });
  }

  miners.push(...rejected.map((row) => ({ ...row, report: null })));
  miners.sort((a, b) => a.btcAddress.localeCompare(b.btcAddress) || a.name.localeCompare(b.name));

  return {
    reports: miners.filter((miner) => miner.report).map((miner) => miner.report),
    miners: miners.map(({ report, ...miner }) => miner),
  };
}

export function chunkReports(reports, size = MAX_REPORTS) {
  const chunks = [];
  for (let i = 0; i < reports.length; i += size) chunks.push(reports.slice(i, i + size));
  return chunks;
}
