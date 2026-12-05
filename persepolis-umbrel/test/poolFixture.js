import Database from "better-sqlite3";

export function writePoolDb(path, rows) {
  const db = new Database(path);
  db.exec("CREATE TABLE address_settings_entity (address TEXT, bestDifficulty REAL)");
  db.exec(`CREATE TABLE ClientEntity (
    address TEXT,
    clientName TEXT,
    sessionId TEXT,
    userAgent TEXT,
    hashRate REAL,
    deletedAt TEXT
  )`);
  db.prepare("INSERT INTO address_settings_entity (address, bestDifficulty) VALUES ('not-a-miner', 1)").run();
  const insert = db.prepare(
    "INSERT INTO ClientEntity (address, clientName, sessionId, userAgent, hashRate, deletedAt) VALUES (?, ?, ?, ?, 1, ?)",
  );
  for (const row of rows) {
    insert.run(
      row.address,
      row.clientName ?? "bitaxe",
      row.sessionId ?? "abcd1234",
      row.userAgent ?? null,
      row.deleted ? "gone" : null,
    );
  }
  db.close();
}
