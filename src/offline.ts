import process from "process";
import { mkdir, readdir, unlink, stat } from "fs/promises";
import { runPrivate } from "./nativeTools";
import type { Message } from "./protocol";
import type { WorkspaceCache } from "./cache";

// Only the native Linux host has this dependency. The small NSH snapshot
// remains usable on every host and seeds the database on first write.
const directory =
  process.platform === "linux" && process.dataDir ? process.dataDir + "/offline" : "";

async function file(account: string) {
  const key = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(account));
  return directory + "/" + Buffer.from(key).toString("hex") + ".db";
}

export async function clearDatabase(account?: string) {
  if (!directory) {
    return;
  }

  const names = account
    ? [(await file(account)).split("/").pop()!]
    : await readdir(directory).catch(() => []);
  for (const name of names) {
    if (!/^[0-9a-f]{64}\.db$/.test(name)) {
      continue;
    }

    for (const ext of ["", "-journal", "-shm", "-wal"]) {
      if (await stat(directory + "/" + name + ext).catch(() => null)) {
        await unlink(directory + "/" + name + ext).catch((e: unknown) => {
          if ((e as { code?: string }).code !== "ENOENT") {
            throw e;
          }
        });
      }
    }
  }
}

function text(value: string) {
  // The CLI also processes dot commands. No input bytes become SQL or a line break.
  return "CAST(X'" + Buffer.from(value).toString("hex") + "' AS TEXT)";
}

const schema = `
PRAGMA foreign_keys=ON;
PRAGMA trusted_schema=OFF;
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS rooms (rid TEXT PRIMARY KEY, payload TEXT NOT NULL, checkpoint INTEGER, saved INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages (rid TEXT REFERENCES rooms ON DELETE CASCADE, mid TEXT, stamp INTEGER, changed INTEGER, payload TEXT NOT NULL, PRIMARY KEY(rid,mid));
CREATE INDEX IF NOT EXISTS timeline ON messages(rid,stamp DESC,mid DESC);
PRAGMA user_version=1;
`;

export function snapshotSQL(cache: WorkspaceCache, changes: Message[]) {
  const statements = [schema, "CREATE TEMP TABLE keep(rid TEXT PRIMARY KEY);"];
  const rooms = new Set<string>();

  for (const room of cache.rooms) {
    if (room.encrypted) {
      continue;
    }

    rooms.add(room.id);
    const rid = text(room.id);
    statements.push(
      "INSERT OR IGNORE INTO keep VALUES(" + rid + ");",
      "INSERT INTO rooms VALUES (" +
        [
          rid,
          text(JSON.stringify(room)),
          Number(cache.checkpoints?.[room.id]) || 0,
          Number(cache.savedAt) || 0,
        ].join(",") +
        ") ON CONFLICT(rid) DO UPDATE SET payload=excluded.payload, checkpoint=excluded.checkpoint,saved=excluded.saved;",
    );
  }

  statements.push("DELETE FROM rooms WHERE rid NOT IN (SELECT rid FROM keep);");

  for (const m of changes) {
    if (
      !rooms.has(m.rid) ||
      !m.id ||
      m.systemType === "e2e" ||
      m.encryptedRaw ||
      m.decrypted ||
      m.placeholder === "message.encrypted"
    ) {
      continue;
    }

    const item = JSON.stringify(m);
    if (item.length > 131072) {
      continue;
    }

    statements.push(
      "INSERT INTO messages VALUES(" +
        [text(m.rid), text(m.id), Number(m.time) || 0, Number(m.updated) || 0, text(item)].join(
          ",",
        ) +
        ") ON CONFLICT(rid,mid) DO UPDATE SET payload=excluded.payload,stamp=excluded.stamp,changed=excluded.changed WHERE excluded.changed>=messages.changed;",
    );
  }

  statements.push("COMMIT;");
  return statements.join("\n");
}

async function sql(path: string, query: string) {
  const r = await runPrivate(
    "/usr/bin/sqlite3",
    ["-init", "/dev/null", "-batch", "-bail", "-safe", "-cmd", ".timeout 2500", path],
    query + "\n",
  );

  if (r.code !== 0) {
    throw Error("offline storage");
  }

  return r.output.trim();
}

let unavailable = false;

export async function archive(account: string, cache: WorkspaceCache, changes: Message[]) {
  if (!directory || unavailable) {
    return;
  }

  await mkdir(directory, { mode: 0o700, recursive: true });
  const path = await file(account);
  const existing = await stat(path).catch(() => undefined);
  const items = existing ? changes : [...Object.values(cache.messages).flat(), ...changes];
  try {
    await sql(path, snapshotSQL(cache, items));
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") {
      unavailable = true;
    }

    throw e;
  }
}

export async function forgetArchived(account: string, rid: string, ids?: Set<string>) {
  if (!directory || unavailable) {
    return;
  }

  const path = await file(account);

  if (!(await stat(path).catch(() => null))) {
    return;
  }

  if (ids?.size === 0) {
    return;
  }

  const filter = ids?.size ? " AND mid IN (" + [...ids].map(text).join(",") + ")" : "";
  await sql(path, "DELETE FROM messages WHERE rid=" + text(rid) + filter + ";");
}

export type OfflineQuery = {
  before?: Pick<Message, "time" | "id">;
  id?: string;
  query?: string;
  author?: string;
  date?: string;
  kind?: string | null;
  userId?: string;
  filename?: string;
  offset?: number;
};

export function historySQL(rid: string, filter: OfflineQuery = {}) {
  const where = ["rid=" + text(rid), "json_extract(payload,'$.systemType') IS NOT 'rm'"];
  const { before, id, query, author, date, kind, filename } = filter;

  if (before) {
    where.push("(stamp,mid)<(" + (Number(before.time) || 0) + "," + text(before.id) + ")");
  }

  if (id) {
    where.push("mid=" + text(id));
  }

  if (query) {
    where.push("instr(lower(json_extract(payload,'$.text')),lower(" + text(query) + "))>0");
  }

  if (author) {
    where.push(
      "lower(json_extract(payload,'$.username'))=lower(" + text(author.replace(/^@/, "")) + ")",
    );
  }

  if (date) {
    where.push("date(stamp/1000,'unixepoch','localtime')=" + text(date));
  }

  if (kind === "pinned") {
    where.push("json_extract(payload,'$.pinned')=1");
  }

  if (kind === "starred") {
    where.push(
      "EXISTS(SELECT 1 FROM json_each(payload,'$.starredIds') WHERE value=" +
        text(filter.userId ?? "") +
        ")",
    );
  }

  if (kind === "link") {
    where.push("lower(json_extract(payload,'$.text')) LIKE '%http%://%'");
  }

  if (filename) {
    const needle = "lower(" + text(filename) + ")";
    where.push(
      "(instr(lower(coalesce(json_extract(payload,'$.attachment'),''))," +
        needle +
        ")>0 OR EXISTS(SELECT 1 FROM json_each(payload,'$.files') WHERE instr(lower(coalesce(json_extract(value,'$.title'),''))," +
        needle +
        ")>0) OR EXISTS(SELECT 1 FROM json_each(payload,'$.images') WHERE instr(lower(coalesce(json_extract(value,'$.title'),''))," +
        needle +
        ")>0))",
    );
  }

  return (
    "SELECT payload FROM messages WHERE " +
    where.join(" AND ") +
    " ORDER BY stamp DESC,mid DESC LIMIT 41 OFFSET " +
    Math.max(0, Math.trunc(filter.offset ?? 0)) +
    ";"
  );
}

export async function localPage(account: string, rid: string, filter: OfflineQuery) {
  if (!directory || unavailable) {
    return;
  }

  const path = await file(account);

  if (!(await stat(path).catch(() => null))) {
    return;
  }

  const output = await sql(path, historySQL(rid, filter));
  return output ? output.split("\n").map((line) => JSON.parse(line) as Message) : [];
}

export async function recoverRooms(account: string) {
  if (!directory || unavailable) {
    return;
  }

  const path = await file(account);

  if (!(await stat(path).catch(() => null))) {
    return;
  }

  const output = await sql(
    path,
    "SELECT json_object('room',json(payload),'checkpoint',checkpoint,'saved',saved) FROM rooms ORDER BY rowid;",
  );

  if (!output) {
    return;
  }

  const rows = output.split("\n").map((line) => JSON.parse(line));
  return JSON.stringify({
    version: 1,
    savedAt: rows[0].saved,
    rooms: rows.map((r) => r.room),
    checkpoints: Object.fromEntries(rows.map((r) => [r.room.id, r.checkpoint])),
  });
}
