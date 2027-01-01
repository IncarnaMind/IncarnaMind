import { join } from "node:path";
import { expect, test } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { replyingModel } from "../helpers/models";

test("an app left open clears expired activity while keeping recent activity", async () => {
  let now = new Date("2026-01-01T12:00:00.000Z");
  const { core, dataDir } = await startAgentsCore(replyingModel("ok"), { now: () => now });
  try {
    const { pairing, launch } = await core.connectAgent({
      name: "Test Agent",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
    });
    await core.setAgentsEnabled(true);
    const client = await connectLegacyAgent(launch);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      for (const [id, at] of [
        ["expired", "2026-01-01T12:00:00.000Z"],
        ["recent", "2026-02-01T12:00:00.000Z"],
      ]) {
        db.run(
          `INSERT INTO agent_activity (id, pairing_id, tool, summary, outcome, problem, result_count,
             document_ids, effects, duration_ms, request_id, created_at, updated_at, deleted_at)
           VALUES (?, ?, 'search', '', 'done', NULL, 0, '[]', '[]', 1, NULL, ?, ?, ?)`,
          [id, pairing.id, at, at, at],
        );
      }
    } finally {
      db.close();
    }
    now = new Date("2026-02-03T12:00:00.000Z");
    await client.callTool({ name: "list_minds", arguments: {} });
    await client.close();
    expect(await core.listAgentActivity(pairing.id)).toHaveLength(1);
    const checked = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const kept = checked.all<{ id: string }>(
        "SELECT id FROM agent_activity WHERE id IN ('expired', 'recent') ORDER BY id",
      );
      expect(kept.map(({ id }) => id)).toEqual(["recent"]);
    } finally {
      checked.close();
    }
  } finally {
    await core.close();
  }
});
