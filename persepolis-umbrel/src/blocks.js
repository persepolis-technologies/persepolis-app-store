import { canonicalAddress } from "./btcAddress.js";

// Matches persepolis_app/src/limits.mo.
const IDENTITY = /^[A-Za-z0-9._:-]+$/;
const MAX_NAME = 64;
const MAX_SESSION = 32;
const MAX_HEIGHT = 10_000_000;

function heightOf(value) {
  if (typeof value === "bigint") {
    if (value < 1n || value > BigInt(MAX_HEIGHT)) return null;
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 1 || value > MAX_HEIGHT) return null;
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    try {
      const height = BigInt(value.trim());
      if (height < 1n || height > BigInt(MAX_HEIGHT)) return null;
      return height;
    } catch {
      return null;
    }
  }
  return null;
}

function sessionOf(value) {
  if (value == null) return [];
  const text = String(value).trim();
  if (text.length === 0) return [];
  if (text.length > MAX_SESSION || !IDENTITY.test(text)) return [];
  return [text];
}

function skipped(block, reason) {
  return {
    btcAddress: typeof block?.btcAddress === "string" ? block.btcAddress : "",
    name: typeof block?.name === "string" ? block.name : "",
    height: null,
    sessionId: null,
    state: "skipped",
    reason,
  };
}

/**
 * Turn Public Pool `blocksFound` rows into canister block reports.
 * A bad row is left out, so it cannot make the canister reject the rest.
 */
export function buildBlocks({ blocks }) {
  const seen = new Set();
  const reports = [];
  const rows = [];

  for (const block of blocks ?? []) {
    const address = canonicalAddress(block?.btcAddress);
    const name = typeof block?.name === "string" ? block.name.trim() : "";
    if (!address) {
      rows.push(skipped(block, "The Bitcoin address is not a mainnet address the canister accepts."));
      continue;
    }
    if (name.length === 0 || name.length > MAX_NAME || !IDENTITY.test(name)) {
      rows.push(skipped({ ...block, btcAddress: address }, "The worker name on this block is not one the canister accepts."));
      continue;
    }
    const height = heightOf(block?.height);
    if (height == null) {
      rows.push(skipped({ ...block, btcAddress: address, name }, "The block height is missing or out of range."));
      continue;
    }
    if (seen.has(height.toString())) continue;
    seen.add(height.toString());
    const sessionId = sessionOf(block?.sessionId);
    reports.push({
      btcAddress: address,
      name,
      height,
      sessionId,
    });
    rows.push({
      btcAddress: address,
      name,
      height: height.toString(),
      sessionId: sessionId[0] ?? null,
      state: "included",
      reason: null,
    });
  }

  return { blocks: reports, rows };
}
