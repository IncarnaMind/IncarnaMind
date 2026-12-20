import { describe, expect, test } from "vitest";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";

/**
 * A Question asked beside a Mind reads that Mind (#544), through the core's
 * public interface as the assistant asks: the Mind in focus is read the way a
 * Question in a Mind reads its Blocks, the selection first, a long Mind cut
 * by its own rules, and the Answer records which Mind it read, and its version.
 */













describe("The migration", () => {
  // protects=migration 72 gives a Question where the User was and an Answer the Mind it read, and is recorded; fails_when=a column is missing or the version isn't recorded; no_claim=what the columns hold, which the tests above cover.
  test("72 adds the focus and the Mind read to conversation messages", async () => {
    const dataDir = await createTempDataFolder();
    startCore(dataDir).close();

    const columns = queryDatabase<{ name: string }>(
      dataDir,
      "SELECT name FROM pragma_table_info('conversation_messages')",
    ).map((column) => column.name);
    expect(columns).toEqual(
      expect.arrayContaining(["focus", "read_mind_id", "read_mind_version", "read_partial"]),
    );
    expect(
      queryDatabase<{ version: number }>(
        dataDir,
        "SELECT version FROM schema_migrations WHERE version = 72",
      ),
    ).toEqual([{ version: 72 }]);
  });
});

