import { join } from "node:path";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { forgetPurgedActivity } from "../../src/core/forgetPurgedActivity";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";

test("clears the affected calls in a 100,000-row activity history", async () => {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  const gone = await core.createMind({ title: "Tides" });
  await core.deleteMind(gone.id);
  await core.deletePermanently([{ kind: "mind", id: gone.id }]);
  await core.close();
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run(
      `WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 100000)
      INSERT INTO agent_activity (id, pairing_id, tool, summary, outcome, effects, duration_ms, created_at, updated_at)
      SELECT CAST(n AS TEXT), 'pair', 'read_mind', 'tide', 'done',
        json_array(json_object('action', 'read', 'scope', json_object('kind', 'mind', 'mindId',
          CASE WHEN n % 100 = 0 THEN ? ELSE 'other' END))), 0, '2026', '2026' FROM numbers`,
      [gone.id],
    );
    const first = performance.now();
    forgetPurgedActivity(db);
    const cleaned = performance.now();
    forgetPurgedActivity(db);
    const repeated = performance.now();
    const row = db.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM agent_activity WHERE summary = ''",
    );
    expect(Number(row?.count)).toBe(1000);
    console.log(
      `100,000 activity rows: first cleanup ${(cleaned - first).toFixed(1)} ms, next start ${(repeated - cleaned).toFixed(1)} ms`,
    );
  } finally {
    db.close();
  }
}, 60_000);
