const HASHRATE_UNITS = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s", "EH/s"];

const REPORT_PROBLEMS = {
  addressTooLong: "the Bitcoin address is longer than 128 characters",
  difficultyTooHigh: "the best difficulty is above the canister limit",
  duplicateMiner: "the same address and name appears twice in one push",
  emptyAddress: "the Bitcoin address is empty",
  emptyName: "the worker name is empty",
  hashrateTooHigh: "the hashrate is above 10 EH/s",
  invalidAddress: "the Bitcoin address is not a mainnet address",
  invalidName: "the worker name uses characters the canister rejects",
  invalidSession: "the session id uses characters the canister rejects",
  invalidUserAgent: "the user agent uses characters the canister rejects",
  nameTooLong: "the worker name is longer than 64 characters",
  negativeSession: "the session start is negative",
  sessionInFuture: "the session start is more than a day ahead of the canister",
  sessionTooLong: "the session id is longer than 32 characters",
  sessionTooOld: "the session start is before the Bitcoin genesis block",
  userAgentTooLong: "the user agent is longer than 128 characters",
};

export function variantName(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  return keys.length === 1 ? keys[0] : null;
}

export function formatHashrate(value) {
  const n = typeof value === "bigint" ? Number(value) : Number(value);
  if (!Number.isFinite(n) || n < 0) return { text: "0", unit: "H/s", label: "0 H/s" };
  let scaled = n;
  let unit = 0;
  while (scaled >= 1000 && unit < HASHRATE_UNITS.length - 1) {
    scaled /= 1000;
    unit += 1;
  }
  const digits = scaled >= 100 || unit === 0 ? 0 : scaled >= 10 ? 1 : 2;
  const text = scaled.toFixed(digits);
  return { text, unit: HASHRATE_UNITS[unit], label: `${text} ${HASHRATE_UNITS[unit]}` };
}

export function formatDifficulty(value) {
  const n = typeof value === "bigint" ? Number(value) : Number(value);
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(n >= 10_000_000_000 ? 0 : 2)} G`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 2)} M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)} k`;
  return String(Math.floor(n));
}

export function explainReportProblem(problem) {
  const name = variantName(problem) ?? (typeof problem === "string" ? problem : null);
  return REPORT_PROBLEMS[name] ?? "the canister rejected the report";
}

const BLOCK_PROBLEMS = {
  addressTooLong: "the Bitcoin address is longer than 128 characters",
  duplicateBlock: "the same block height appears twice in one push",
  emptyAddress: "the Bitcoin address is empty",
  emptyName: "the worker name is empty",
  heightTooHigh: "the block height is above 10000000",
  heightTooLow: "the block height is below 1",
  invalidAddress: "the Bitcoin address is not a mainnet address",
  invalidName: "the worker name uses characters the canister rejects",
  invalidSession: "the session id uses characters the canister rejects",
  nameTooLong: "the worker name is longer than 64 characters",
  sessionTooLong: "the session id is longer than 32 characters",
};

function blockLabel(blocks, index) {
  const block = Number.isInteger(index) ? blocks[index] : null;
  if (!block) return `block ${index}`;
  return `block ${block.height} for ${block.btcAddress}`;
}

export function explainBlockError(error, blocks = []) {
  const name = variantName(error);
  if (name === "anonymous") {
    return "The canister rejected the block as anonymous. The app identity did not sign it.";
  }
  if (name === "emptyBatch") {
    return "The canister rejected an empty block push. Nothing was sent.";
  }
  if (name === "tooManyBlocks") {
    return "The push had more than 100 blocks. Nothing was saved.";
  }
  if (name === "canisterPaused") {
    return "An admin has paused the Persepolis canister. Block pushes are refused until it is resumed.";
  }
  const detail = name ? error[name] ?? {} : {};
  const index = Number(detail.index);
  const label = blockLabel(blocks, index);
  if (name === "unknownAddress") {
    return `${label} was not saved. That address has no miner stored on Persepolis yet.`;
  }
  if (name === "notOwner") {
    return `${label} belongs to a different principal. This app will not overwrite it.`;
  }
  if (name === "blockConflict") {
    return `${label} is already stored for a different miner.`;
  }
  if (name === "invalidBlock") {
    const problem = variantName(detail.problem) ?? (typeof detail.problem === "string" ? detail.problem : null);
    return `${label} was rejected: ${BLOCK_PROBLEMS[problem] ?? "the canister rejected the block"}.`;
  }
  return "The canister rejected the block push.";
}

export function explainSubmitError(error, reports = []) {
  const name = variantName(error);
  if (name === "anonymous") {
    return "The canister rejected the call as anonymous. The app identity did not sign it.";
  }
  if (name === "emptyBatch") {
    return "The canister rejected an empty push. Nothing was sent.";
  }
  if (name === "tooManyReports") {
    return "The push had more than 100 miners. Nothing was saved.";
  }
  if (name === "canisterPaused") {
    return "An admin has paused the Persepolis canister. Pushes are refused until it is resumed.";
  }
  if (name === "notOwner" || name === "minerPaused" || name === "invalidReport") {
    const detail = error[name] ?? {};
    const index = Number(detail.index);
    const miner = Number.isInteger(index) ? reports[index] : null;
    const who = miner ? `${miner.name} for ${miner.btcAddress}` : `report ${index}`;
    if (name === "notOwner") {
      return `${who} is owned by a different principal. This app will not overwrite it. Nothing in this push was saved.`;
    }
    if (name === "minerPaused") {
      return `An admin has paused ${who}. Nothing in this push was saved.`;
    }
    return `${who} was rejected: ${explainReportProblem(detail.problem)}. Nothing in this push was saved.`;
  }
  return "The canister rejected the push.";
}

export function errorChain(error) {
  const parts = [];
  const seen = new Set();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (current.code) parts.push(String(current.code));
    if (typeof current.message === "string" && current.message.length > 0) parts.push(current.message);
    current = current.cause;
  }
  return parts.join(" ");
}

export function explainNetworkError(error, target) {
  const message = errorChain(error) || String(error);
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) {
    return `Could not resolve ${target}. From this Umbrel, Public Pool is usually http://public-pool_proxy_1/api.`;
  }
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN/i.test(message)) {
    return `Could not reach ${target}. It may be stopped, or the network may be down.`;
  }
  if (/AbortError|timed out|timeout/i.test(message)) {
    return `${target} did not answer in time. The network may be down.`;
  }
  if (/certificate|UNABLE_TO_VERIFY|CERT_|SSL/i.test(message)) {
    return `The TLS certificate for ${target} could not be verified.`;
  }
  return `Could not reach ${target}. ${message}`;
}

export function nsToIso(ns) {
  if (typeof ns !== "bigint") return null;
  const ms = ns / 1_000_000n;
  if (ms > BigInt(Number.MAX_SAFE_INTEGER) || ms < 0n) return null;
  const date = new Date(Number(ms));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
