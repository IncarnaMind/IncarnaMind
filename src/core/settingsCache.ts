import type { Database } from "./storage";

const watchedDbs = new WeakSet<Database>();

function ensureSettingsTriggers(db: Database): void {
  if (watchedDbs.has(db)) return;
  db.exec(
    `CREATE TEMP TABLE IF NOT EXISTS _settings_ver (v INTEGER NOT NULL);
     INSERT INTO temp._settings_ver (v) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM temp._settings_ver);`,
  );
  const existing = new Set(
    db
      .all<{ name: string }>("SELECT name FROM main.sqlite_master WHERE type = 'table'")
      .map((row) => row.name),
  );
  const stmts: string[] = [];
  for (const tbl of ["user_settings", "device_settings"] as const) {
    if (!existing.has(tbl)) continue;
    stmts.push(
      `CREATE TEMP TRIGGER IF NOT EXISTS _stv_ins_${tbl} AFTER INSERT ON main.${tbl}
       BEGIN UPDATE _settings_ver SET v = v + 1; END;`,
      `CREATE TEMP TRIGGER IF NOT EXISTS _stv_upd_${tbl} AFTER UPDATE ON main.${tbl}
       BEGIN UPDATE _settings_ver SET v = v + 1; END;`,
      `CREATE TEMP TRIGGER IF NOT EXISTS _stv_del_${tbl} AFTER DELETE ON main.${tbl}
       BEGIN UPDATE _settings_ver SET v = v + 1; END;`,
    );
  }
  if (stmts.length > 0) db.exec(stmts.join("\n"));
  watchedDbs.add(db);
}

export function parseSettingJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Stamp-keyed cache for `user_settings` and `device_settings`: invalidates whenever either table
 * changes on `db`, or another connection commits (`PRAGMA data_version`).
 */
export function createSettingsCache<T>(db: Database, load: () => T): () => T {
  let cached: { stamp: string; value: T } | null = null;
  return () => {
    ensureSettingsTriggers(db);
    const v = Number(db.get<{ v: number | bigint }>("SELECT v FROM temp._settings_ver")?.v ?? 0);
    const dv = Number(
      db.get<{ data_version: number | bigint }>("PRAGMA data_version")?.data_version ?? 0,
    );
    const stamp = `${v}:${dv}:${db.rollbacks?.() ?? 0}`;
    if (cached?.stamp === stamp) return cached.value;
    const value = load();
    cached = { stamp, value };
    return value;
  };
}
