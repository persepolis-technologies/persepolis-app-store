import Database from "better-sqlite3";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalAddress } from "./btcAddress.js";

const MAX_ADDRESSES = 100;

function quote(name) {
  return `"${name.replaceAll('"', '""')}"`;
}

function readRows(file, readonly) {
  const db = new Database(file, { readonly, fileMustExist: true, timeout: 5000 });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    for (const table of tables) {
      const name = String(table.name ?? "");
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      const columns = db.prepare(`PRAGMA table_info(${quote(name)})`).all();
      const fields = new Set(columns.map((column) => column.name));
      if (!fields.has("address") || !fields.has("clientName") || !fields.has("hashRate")) continue;
      const where = fields.has("deletedAt") ? `WHERE ${quote("deletedAt")} IS NULL` : "";
      return db.prepare(`SELECT DISTINCT ${quote("address")} AS address FROM ${quote(name)} ${where}`).all();
    }
    return [];
  } finally {
    db.close();
  }
}

async function snapshot(dbPath) {
  const dir = await mkdtemp(join(tmpdir(), "persepolis-pool-"));
  const file = join(dir, "pool.sqlite");
  try {
    await copyFile(dbPath, file);
    for (const suffix of ["-wal", "-shm"]) {
      try {
        await copyFile(dbPath + suffix, file + suffix);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    return { dir, file };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

// Public Pool's HTTP API will not list miners. Their addresses live in the
// pool's own database, and each miner's figures still come from /api/client.
export async function listAddresses(dbPath) {
  if (!dbPath) throw new Error("Could not read the miners on Public Pool.");
  let rows;
  try {
    try {
      rows = readRows(dbPath, true);
    } catch (error) {
      const copy = await snapshot(dbPath).catch(() => null);
      if (!copy) throw error;
      try {
        rows = readRows(copy.file, false);
      } finally {
        await rm(copy.dir, { recursive: true, force: true });
      }
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read the miners on Public Pool. ${detail}`);
  }

  const addresses = [];
  const seen = new Set();
  for (const row of rows) {
    const address = canonicalAddress(String(row.address ?? ""));
    if (!address || seen.has(address)) continue;
    seen.add(address);
    addresses.push(address);
    if (addresses.length >= MAX_ADDRESSES) break;
  }
  return addresses;
}
