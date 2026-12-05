import Database from "better-sqlite3";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalAddress } from "./btcAddress.js";

const MAX_ADDRESSES = 100;

function quote(name) {
  return `"${name.replaceAll('"', '""')}"`;
}

function column(fields, names) {
  return names.find((name) => fields.has(name)) ?? null;
}

function readRows(file, readonly, includeDeleted) {
  const db = new Database(file, { readonly, fileMustExist: true, timeout: 5000 });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    for (const table of tables) {
      const name = String(table.name ?? "");
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      const columns = db.prepare(`PRAGMA table_info(${quote(name)})`).all();
      const fields = new Set(columns.map((info) => info.name));
      if (!fields.has("address") || !fields.has("clientName") || !fields.has("hashRate")) continue;
      const sessionId = column(fields, ["sessionId", "session_id"]);
      const userAgent = column(fields, ["userAgent", "user_agent"]);
      const selected = [
        `${quote("address")} AS ${quote("address")}`,
        `${quote("clientName")} AS ${quote("clientName")}`,
        sessionId ? `${quote(sessionId)} AS ${quote("sessionId")}` : `NULL AS ${quote("sessionId")}`,
        userAgent ? `${quote(userAgent)} AS ${quote("userAgent")}` : `NULL AS ${quote("userAgent")}`,
      ];
      const where = fields.has("deletedAt") && !includeDeleted ? `WHERE ${quote("deletedAt")} IS NULL` : "";
      return db.prepare(`SELECT ${selected.join(", ")} FROM ${quote(name)} ${where}`).all();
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

function textOrNull(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

function clientsFrom(rows) {
  const clients = [];
  for (const row of rows) {
    const address = canonicalAddress(String(row.address ?? ""));
    const name = textOrNull(row.clientName);
    if (!address || !name) continue;
    clients.push({
      address,
      name,
      sessionId: textOrNull(row.sessionId),
      userAgent: textOrNull(row.userAgent),
    });
  }
  return clients;
}

async function loadRows(dbPath, includeDeleted) {
  if (!dbPath) throw new Error("Could not read the miners on Public Pool.");
  try {
    try {
      return readRows(dbPath, true, includeDeleted);
    } catch (error) {
      const copy = await snapshot(dbPath).catch(() => null);
      if (!copy) throw error;
      try {
        return readRows(copy.file, false, includeDeleted);
      } finally {
        await rm(copy.dir, { recursive: true, force: true });
      }
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read the miners on Public Pool. ${detail}`);
  }
}

// Public Pool's HTTP API will not list miners, and it leaves the device name
// (the user agent) out of /api/client. Both live in the pool database.
export function addressesOf(clients) {
  const addresses = [];
  const seen = new Set();
  for (const client of clients) {
    if (seen.has(client.address)) continue;
    seen.add(client.address);
    addresses.push(client.address);
    if (addresses.length >= MAX_ADDRESSES) break;
  }
  return addresses;
}

export async function listClients(dbPath, { includeDeleted = false } = {}) {
  return clientsFrom(await loadRows(dbPath, includeDeleted));
}

export async function listAddresses(dbPath) {
  return addressesOf(await listClients(dbPath));
}
