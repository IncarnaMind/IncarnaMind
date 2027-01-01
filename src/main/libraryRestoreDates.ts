import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Database } from "../core/storage";

type Column = { table: string; name: string; where: string };
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function renewRestoreDates(db: Database, displaced: string, now: Date): void {
  const columns: Column[] = [];
  const tables = db.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table'");
  for (const { name } of tables) {
    const names = db
      .all<{ name: string }>(`PRAGMA table_info(${quoted(name)})`)
      .map((item) => item.name);
    if (names.includes("deleted_at")) {
      columns.push({
        table: name,
        name: "deleted_at",
        where: names.includes("purged_at") ? "purged_at IS NULL" : "1",
      });
    }
    if (name === "deleted_folder_items" && names.includes("created_at")) {
      columns.push({ table: name, name: "created_at", where: "1" });
    }
    if (name === "meetings" && names.includes("audio_deleted_at")) {
      columns.push({
        table: name,
        name: "audio_deleted_at",
        where: names.includes("purged_at")
          ? "deleted_at IS NOT NULL AND purged_at IS NULL"
          : "deleted_at IS NOT NULL",
      });
    }
  }
  const choices = audioChoices(displaced);
  const times = new Set<string>();
  for (const choice of choices) if (choice.deletedAt !== null) times.add(choice.deletedAt);
  for (const column of columns) {
    for (const row of db.all<{ time: string }>(
      `SELECT DISTINCT ${quoted(column.name)} AS time FROM ${quoted(column.table)} WHERE ${quoted(column.name)} IS NOT NULL AND ${column.where}`,
    ))
      times.add(row.time);
  }
  const ordered = [...times].sort();
  const mapped = Object.fromEntries(
    ordered.map((time, index) => [
      time,
      new Date(now.getTime() - ordered.length + index).toISOString(),
    ]),
  );
  const json = JSON.stringify(mapped);
  db.transaction(() => {
    for (const column of columns) {
      db.run(
        `UPDATE ${quoted(column.table)} SET ${quoted(column.name)} = json_extract(?, '$."' || ${quoted(column.name)} || '"') WHERE ${quoted(column.name)} IS NOT NULL AND ${column.where}`,
        [json],
      );
    }
    if (!tables.some((table) => table.name === "meetings")) return;
    const names = db
      .all<{ name: string }>('PRAGMA table_info("meetings")')
      .map((item) => item.name);
    if (!names.includes("audio_expires_at")) return;
    const unpurged = names.includes("purged_at") ? " AND purged_at IS NULL" : "";
    db.run(
      `UPDATE meetings SET audio_expires_at = ? WHERE audio_expires_at IS NOT NULL${unpurged}`,
      [new Date(now.getTime() + 86_400_000).toISOString()],
    );
    if (names.includes("audio_kept_at")) {
      for (const row of choices) {
        if (row.at !== null) {
          db.run(
            `UPDATE meetings SET audio_kept_at = ?, audio_expires_at = NULL WHERE id = ?${unpurged}`,
            [row.at, row.id],
          );
        } else if (row.deletedAt !== null) {
          db.run(
            `UPDATE meetings SET audio_kept_at = NULL, audio_expires_at = NULL, audio_deleted_at = ? WHERE id = ?${unpurged}`,
            [mapped[row.deletedAt] ?? row.deletedAt, row.id],
          );
        } else {
          db.run(`UPDATE meetings SET audio_kept_at = NULL WHERE id = ?${unpurged}`, [row.id]);
        }
      }
    }
    const kept = names.includes("audio_kept_at") ? "audio_kept_at IS NULL" : "1";
    const meetings = db.all<{ id: string }>(`SELECT id FROM meetings WHERE ${kept}${unpurged}`);
    for (const meeting of meetings) {
      if (!audioThere(dirname(displaced), meeting.id)) continue;
      db.run("UPDATE meetings SET audio_expires_at = ? WHERE id = ?", [
        new Date(now.getTime() + 86_400_000).toISOString(),
        meeting.id,
      ]);
    }
  });
}

function audioChoices(file: string): { id: string; at: string | null; deletedAt: string | null }[] {
  if (!existsSync(file)) return [];
  try {
    const old = new DatabaseSync(file, { readOnly: true });
    try {
      return old
        .prepare("SELECT id, audio_kept_at AS at, audio_deleted_at AS deletedAt FROM meetings")
        .all()
        .flatMap((row) =>
          typeof row.id === "string" &&
          (typeof row.at === "string" || row.at === null) &&
          (typeof row.deletedAt === "string" || row.deletedAt === null)
            ? [{ id: row.id, at: row.at, deletedAt: row.deletedAt }]
            : [],
        );
    } finally {
      old.close();
    }
  } catch (error) {
    console.warn(
      "libraryRestore.audioChoicesUnreadable",
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
}

function audioThere(dataDir: string, id: string): boolean {
  try {
    return readdirSync(join(dataDir, "meetings", id)).some((name) =>
      /^(microphone|system)-\d{10}\.wav$/.test(name),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    console.warn(
      "libraryRestore.audioUnreadable",
      error instanceof Error ? error.message : String(error),
    );
    return true;
  }
}
