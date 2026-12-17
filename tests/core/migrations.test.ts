import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DataFromNewerVersionError } from "../../src/core/errors";
import { wasIn } from "../../src/core/recentlyDeleted";
import { type Database, migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { createTempDataFolder } from "../helpers/core";

const userVersion = (db: ReturnType<typeof openDatabase>) =>
  db.get<{ user_version: number }>("PRAGMA user_version")?.user_version;

describe("Migrations", () => {
  test("keeps old conversation turns without inventing a start time", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "old-turns.db"));
    try {
      migrate(
        db,
        migrations.filter((migration) => migration.version < 194),
      );
      db.exec(`
        INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, created_at, updated_at)
          VALUES ('conversation', 'note', 'pairing', 'session', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
        INSERT INTO own_ai_turns (id, conversation_id, request, outcome, created_at, updated_at)
          VALUES ('turn', 'conversation', 'Read the Document', 'landed', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z');
      `);
      migrate(db);
      expect(
        db.get("SELECT request, created_at, started_at FROM own_ai_turns WHERE id = 'turn'"),
      ).toEqual({
        request: "Read the Document",
        created_at: "2026-01-01T00:00:00.000Z",
        started_at: null,
      });
    } finally {
      db.close();
    }
  });
  // protects=a database from before the AI kept its own abilities in a Note's conversation (#3653) gains what it asks and its mode: every live conversation begins anew once, a deleted one is left as it was, and the requests are kept; fails_when=an existing conversation resumes the prompt that said it had no tools, or a database at 163 doesn't open
  test("a conversation kept before 164 begins anew once, with its requests kept", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "conversations.db"));
    try {
      migrate(
        db,
        migrations.filter((migration) => migration.version < 164),
      );
      db.exec(`
        INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, created_at, updated_at, deleted_at)
          VALUES ('live', 'm1', 'p1', 's1', '0', '0', NULL), ('gone', 'm2', 'p1', 's2', '0', '0', '1');
        INSERT INTO own_ai_turns (id, conversation_id, request, outcome, created_at, updated_at)
          VALUES ('t1', 'live', 'count the late crossings', 'landed', '0', '0');
      `);
      migrate(db);
      expect(db.all("SELECT id, renewed FROM own_ai_conversations ORDER BY id")).toEqual([
        { id: "gone", renewed: 0 },
        { id: "live", renewed: 1 },
      ]);
      expect(db.all("SELECT request, mode FROM own_ai_turns")).toEqual([
        { request: "count the late crossings", mode: null },
      ]);
      expect(db.all("SELECT * FROM own_ai_questions")).toEqual([]);
    } finally {
      db.close();
    }
  });

  // protects=live conversations from before the updated Note-writing instructions (#3847) begin anew once on upgrade, while deleted ones stay untouched and earlier turns stay kept; fails_when=a live conversation at 165 keeps renewed=0 and resumes the stale system prompt
  test("a live conversation kept before 166 begins anew once, leaving deleted ones untouched (#3847)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "conversations-166.db"));
    try {
      migrate(
        db,
        migrations.filter((migration) => migration.version < 166),
      );
      db.exec(`
        INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, renewed, anew, created_at, updated_at, deleted_at)
          VALUES ('live', 'm1', 'p1', 's1', 0, 0, '0', '0', NULL), ('gone', 'm2', 'p1', 's2', 0, 0, '0', '0', '1');
        INSERT INTO own_ai_turns (id, conversation_id, request, outcome, created_at, updated_at)
          VALUES ('t1', 'live', 'summarise interviews', 'landed', '0', '0');
      `);
      migrate(db);
      expect(db.all("SELECT id, renewed FROM own_ai_conversations ORDER BY id")).toEqual([
        { id: "gone", renewed: 0 },
        { id: "live", renewed: 1 },
      ]);
      expect(db.all("SELECT request FROM own_ai_turns")).toEqual([
        { request: "summarise interviews" },
      ]);
    } finally {
      db.close();
    }
  });

  // protects=a database upgraded to 172 gains the sync-ready agent_file_not_cited table without touching existing Not cited Documents (#3860); fails_when=migration 172 fails on a 171 database, omits sync-ready columns/unique index, or clears existing Not cited marks
  test("migration 172 creates agent_file_not_cited and leaves pre-existing Not cited Documents untouched (#3860)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "not-cited-172.db"));
    try {
      migrate(
        db,
        migrations.filter((migration) => migration.version < 172),
      );
      const at = "2026-11-28T09:00:00.000Z";
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, not_cited, status, created_at, updated_at)
         VALUES ('doc-user', 'hash-user', 'Workings', 'docx', 1, 1, 'ready', ?, ?)`,
        [at, at],
      );
      migrate(db);
      expect(
        db.get<{ not_cited: number }>("SELECT not_cited FROM documents WHERE id = 'doc-user'"),
      ).toEqual({ not_cited: 1 });
      expect(db.all("SELECT * FROM agent_file_not_cited")).toEqual([]);
      const columns = db
        .all<{ name: string }>("PRAGMA table_info(agent_file_not_cited)")
        .map((row) => row.name);
      expect(columns).toEqual(["id", "document_id", "created_at", "updated_at", "deleted_at"]);
      db.run(
        `INSERT INTO agent_file_not_cited (id, document_id, created_at, updated_at)
         VALUES ('m1', 'doc-a', ?, ?)`,
        [at, at],
      );
      expect(() =>
        db.run(
          `INSERT INTO agent_file_not_cited (id, document_id, created_at, updated_at)
           VALUES ('m2', 'doc-a', ?, ?)`,
          [at, at],
        ),
      ).toThrow();
      db.run("UPDATE agent_file_not_cited SET deleted_at = ?, updated_at = ? WHERE id = 'm1'", [
        at,
        at,
      ]);
      expect(() =>
        db.run(
          `INSERT INTO agent_file_not_cited (id, document_id, created_at, updated_at)
           VALUES ('m2', 'doc-a', ?, ?)`,
          [at, at],
        ),
      ).not.toThrow();
    } finally {
      db.close();
    }
  });

  test("existing remote Connectors keep their OAuth configuration when header metadata is introduced", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "connectors.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 106),
    );
    const config = { url: "https://synthetic.example.test/mcp", clientId: "registered-app" };
    db.run(
      "INSERT INTO connectors (id, name, transport, config, enabled, created_at, updated_at) VALUES (?, ?, 'http', ?, 1, ?, ?)",
      [
        "00000000-0000-4000-8000-000000000001",
        "Tides",
        JSON.stringify(config),
        "2026-10-25T12:00:00.000Z",
        "2026-10-25T12:00:00.000Z",
      ],
    );
    migrate(db);
    const stored = db.get<{ config: string }>("SELECT config FROM connectors");
    expect(JSON.parse(stored?.config ?? "null")).toEqual({
      ...config,
      connection: "http",
      headers: [],
    });
    db.close();
  });

  test("legacy calendar-local IDs are scoped without attributing an old Note to the remaining calendar", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "calendar.db"));
    try {
      migrate(
        db,
        migrations.filter((entry) => entry.version < 153),
      );
      db.exec(`
        INSERT INTO calendar_accounts (id, service, created_at, updated_at) VALUES ('mac', 'mac', '0', '0');
        INSERT INTO calendars VALUES ('work', 'mac', 'work', 'Work', NULL, 1, '0', '0');
        INSERT INTO calendar_events VALUES
          ('one', 'work', 'same', 'mac:same|', 'Standup', '1', '2', '[]', NULL, '0', '0'),
          ('two', 'work', 'series|2026-11-09T08:00:00Z', 'mac:series|2026-11-09T08:00:00.000Z', 'Weekly', '1', '2', '[]', NULL, '0', '0'),
          ('three', 'work', 'shared', 'invite@example.test|', 'Review', '1', '2', '[]', NULL, '0', '0');
        INSERT INTO minds (id, title, created_at, updated_at) VALUES ('old', 'Old standup', '0', '0');
        INSERT INTO calendar_event_notes (id, mind_id, event_key, event, created_at, updated_at)
          VALUES ('link', 'old', 'mac:same|', '{"title":"Old standup"}', '0', '0');
      `);
      migrate(db);
      const events = db.all<{ event_key: string }>(
        "SELECT event_key FROM calendar_events ORDER BY rowid",
      );
      expect(events.map((row) => row.event_key)).toEqual([
        JSON.stringify(["calendar-local", "work", "same"]),
        JSON.stringify(["calendar-local", "work", "series|2026-11-09T08:00:00Z"]),
        "invite@example.test|",
      ]);
      expect(db.get("SELECT event_key, event FROM calendar_event_notes")).toMatchObject({
        event_key: "mac:same|",
        event: '{"title":"Old standup"}',
      });
    } finally {
      db.close();
    }
  });

  test("version numbers may skip numbers reserved by work in progress", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));

    migrate(db, [
      { version: 1, description: "one", sql: "CREATE TABLE one (id TEXT) STRICT;" },
      { version: 4, description: "four", sql: "CREATE TABLE four (id TEXT) STRICT;" },
    ]);

    expect(userVersion(db)).toBe(4);
    db.close();
  });

  test("versions out of order are refused before anything runs", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));

    expect(() =>
      migrate(db, [
        { version: 4, description: "four", sql: "CREATE TABLE four (id TEXT) STRICT;" },
        { version: 2, description: "two", sql: "CREATE TABLE two (id TEXT) STRICT;" },
      ]),
    ).toThrow(/must increase/);
    expect(userVersion(db)).toBe(0);
    db.close();
  });

  test("a Document read by this pipeline starts with its keyword rows current (#2185)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 114),
    );
    const at = "2026-10-29T09:00:00.000Z";
    for (const [id, version] of [
      ["00000000-0000-4000-8000-000000000001", 15],
      ["00000000-0000-4000-8000-000000000002", 14],
    ] as const) {
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, status, processing_version,
           created_at, updated_at)
         VALUES (?, ?, 'Notes.md', 'markdown', 1, 'ready', ?, ?, ?)`,
        [id, `hash-${version}`, BigInt(version), at, at],
      );
    }

    migrate(db);

    // The rows of a Document at 15 were written by this pipeline or by the rewrite that made
    // them; the others' are rewritten once, as before.
    expect(
      db.all<{ id: string; keywords_version: number }>(
        "SELECT id, keywords_version FROM documents ORDER BY id",
      ),
    ).toEqual([
      { id: "00000000-0000-4000-8000-000000000001", keywords_version: 15 },
      { id: "00000000-0000-4000-8000-000000000002", keywords_version: 0 },
    ]);
    db.close();
  });

  test("the preset Invoice Tag gets its new description only where it is still as seeded, a Linked folder already there counts as scanned, and running it again changes nothing (#2308)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 121),
    );
    const at = "2026-10-29T09:00:00.000Z";
    const seeded = [
      [
        "00000000-0000-4000-8000-000000000001",
        "Invoice",
        "A bill or receipt that asks for or confirms a payment, with items, amounts and dates.",
      ],
      [
        "00000000-0000-4000-8000-000000000002",
        "发票",
        "要求或确认付款的账单或收据，列有项目、金额和日期。",
      ],
      ["00000000-0000-4000-8000-000000000003", "Invoice", "Supplier bills for the shop."],
    ];
    for (const [id, name, description] of seeded) {
      db.run(
        "INSERT INTO tags (id, name, description, preset, created_at, updated_at) VALUES (?, ?, ?, 'invoice', ?, ?)",
        [id ?? "", name ?? "", description ?? "", at, at],
      );
    }
    db.run(
      "INSERT INTO linked_folders (id, path, created_at, updated_at) VALUES (?, '/Users/a/Reports', ?, ?)",
      ["00000000-0000-4000-8000-000000000004", at, at],
    );
    const descriptions = () =>
      db
        .all<{ description: string }>("SELECT description FROM tags ORDER BY id")
        .map((row) => row.description);
    const baselines = () =>
      db
        .all<{ linked_folder_id: string }>(
          "SELECT linked_folder_id FROM linked_folder_baselines WHERE deleted_at IS NULL",
        )
        .map((row) => row.linked_folder_id);

    migrate(
      db,
      migrations.filter((migration) => migration.version < 140),
    );
    const after = descriptions();
    expect(baselines()).toEqual(["00000000-0000-4000-8000-000000000004"]);
    db.exec(migrations.find((migration) => migration.version === 121)?.sql ?? "");
    expect(baselines()).toEqual(["00000000-0000-4000-8000-000000000004"]);

    expect(after).toEqual([
      "A bill or receipt that asks for or confirms payment for goods or services supplied, with items, amounts and dates. Not a quote, an estimate, a price list, an order, a registration, or a donation or gift receipt, for which nothing is supplied.",
      "就已提供的商品或服务要求或确认付款的账单或收据，列有项目、金额和日期。报价单、估价、价目表、订单、报名表，以及没有提供商品或服务的捐赠或赠与收据，都不算。",
      "Supplier bills for the shop.",
    ]);
    expect(descriptions()).toEqual(after);

    // As kinds (#2339), the seeded words give way to the kind's own, and the User's stay.
    migrate(db, migrations);
    expect(descriptions()).toEqual(["", "", "Supplier bills for the shop."]);
    db.close();
  });

  test("a Meeting recorded before keeps its Transcript Document, found where IncarnaMind keeps it (#1253)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 118),
    );
    const at = "2026-10-29T09:00:00.000Z";
    const mind = "00000000-0000-4000-8000-000000000001";
    const transcribed = "00000000-0000-4000-8000-000000000002";
    const silent = "00000000-0000-4000-8000-000000000003";
    const document = "00000000-0000-4000-8000-000000000004";
    const older = "00000000-0000-4000-8000-000000000005";
    const added = "00000000-0000-4000-8000-000000000006";
    db.run("INSERT INTO minds (id, created_at, updated_at) VALUES (?, ?, ?)", [mind, at, at]);
    for (const id of [transcribed, silent]) {
      db.run(
        `INSERT INTO meetings (id, mind_id, status, created_at, updated_at)
         VALUES (?, ?, 'stopped', ?, ?)`,
        [id, mind, at, at],
      );
    }
    db.run(
      `INSERT INTO documents (id, content_hash, name, kind, size, status, path, source_kind,
         relative_path, created_at, updated_at)
       VALUES (?, 'hash', 'Transcript · Weekly call', 'transcript', 1, 'ready', ?, 'data-folder',
         ?, ?, ?)`,
      [document, `/data/Transcripts/${transcribed}.vtt`, `Transcripts/${transcribed}.vtt`, at, at],
    );
    // An older Document of the same file, and a .vtt the User added of a name like it, aren't it.
    db.run(
      `INSERT INTO documents (id, content_hash, name, kind, size, status, path, source_kind,
         relative_path, created_at, updated_at, deleted_at)
       VALUES (?, 'old', 'Transcript', 'transcript', 1, 'ready', ?, 'data-folder', ?, ?, ?, ?)`,
      [
        older,
        `/data/Transcripts/${transcribed}.vtt`,
        `Transcripts/${transcribed}.vtt`,
        "2026-10-28T09:00:00.000Z",
        "2026-10-28T09:00:00.000Z",
        at,
      ],
    );
    db.run(
      `INSERT INTO documents (id, content_hash, name, kind, size, status, path, source_kind,
         created_at, updated_at)
       VALUES (?, 'mine', 'Weekly call.vtt', 'transcript', 1, 'ready', ?, 'file', ?, ?)`,
      [added, `/Users/me/Transcripts/${silent}.vtt`, at, at],
    );

    migrate(db);

    expect(
      db.all<{ id: string; transcript_document_id: string | null; purged_at: string | null }>(
        "SELECT id, transcript_document_id, purged_at FROM meetings ORDER BY id",
      ),
    ).toEqual([
      { id: transcribed, transcript_document_id: document, purged_at: null },
      { id: silent, transcript_document_id: null, purged_at: null },
    ]);
    db.close();
  });

  test("a migration with a lower number that lands later still runs", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    const one = { version: 1, description: "one", sql: "CREATE TABLE one (id TEXT) STRICT;" };
    const six = { version: 6, description: "six", sql: "CREATE TABLE six (id TEXT) STRICT;" };
    const five = { version: 5, description: "five", sql: "CREATE TABLE five (id TEXT) STRICT;" };

    migrate(db, [one, six]);
    migrate(db, [one, five, six]);

    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'five'")).toBeDefined();
    expect(userVersion(db)).toBe(6);
    db.close();
  });

  test("a database with a migration this version doesn't know is refused", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    const one = { version: 1, description: "one", sql: "CREATE TABLE one (id TEXT) STRICT;" };
    const two = { version: 2, description: "two", sql: "CREATE TABLE two (id TEXT) STRICT;" };

    migrate(db, [one, two]);

    expect(() => migrate(db, [one])).toThrow(DataFromNewerVersionError);
    db.close();
  });

  test("a newer database names its newest migration and is left untouched", async () => {
    const file = join(await createTempDataFolder(), "test.db");
    const db = openDatabase(file);
    const one = { version: 1, description: "one", sql: "CREATE TABLE one (id TEXT) STRICT;" };
    const two = { version: 2, description: "two", sql: "CREATE TABLE two (id TEXT) STRICT;" };
    const three = { version: 3, description: "three", sql: "CREATE TABLE three (id TEXT) STRICT;" };
    migrate(db, [one, two, three]);
    db.close();
    const before = createHash("sha256").update(readFileSync(file)).digest("hex");

    const reopened = openDatabase(file);
    let caught: unknown;
    try {
      migrate(reopened, [one]);
    } catch (error) {
      caught = error;
    }
    reopened.close();

    expect(caught).toBeInstanceOf(DataFromNewerVersionError);
    expect((caught as DataFromNewerVersionError).newestVersion).toBe(3);
    expect(createHash("sha256").update(readFileSync(file)).digest("hex")).toBe(before);
  });

  test("a database from before migrations were recorded keeps what it applied", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    db.exec("CREATE TABLE one (id TEXT) STRICT; PRAGMA user_version = 1;");

    migrate(db, [
      { version: 1, description: "one", sql: "CREATE TABLE one (id TEXT) STRICT;" },
      { version: 2, description: "two", sql: "CREATE TABLE two (id TEXT) STRICT;" },
    ]);

    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'two'")).toBeDefined();
    expect(userVersion(db)).toBe(2);
    db.close();
  });

  test("a fresh database reaches the latest version", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));

    migrate(db);

    expect(userVersion(db)).toBe(migrations.at(-1)?.version);
    expect(db.all("SELECT version FROM schema_migrations")).toHaveLength(migrations.length);
    db.close();
  });

  test("the item index on deleted_folder_items is added to an existing database, and its lookup uses it", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 131),
    );
    const at = "2026-10-01T00:00:00.000Z";
    db.run(
      `INSERT INTO deleted_folder_items
         (id, folder_id, item_kind, item_id, suggested, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      ["00000000-0000-4000-8000-000000000001", "folder-a", "document", "document-a", at, at],
    );

    migrate(db);

    expect(userVersion(db)).toBe(migrations.at(-1)?.version);
    expect(db.all("SELECT id FROM deleted_folder_items")).toEqual([
      { id: "00000000-0000-4000-8000-000000000001" },
    ]);
    // The listing's own subquery, in the context its Documents query gives it.
    const plan = db
      .all<{ detail: string }>(
        `EXPLAIN QUERY PLAN SELECT ${wasIn("document", "d")} AS folder_id FROM documents d`,
      )
      .map((row) => row.detail)
      .join("\n");
    expect(plan).toContain("deleted_folder_items_by_item");
    db.close();
  });

  // protects=a Library made before 174 keeps one name row a Document, its newest, and its start and per-Document lookups find their rows by index (#3989); fails_when=an older name row stays and still finds its Document, or a lookup reads a whole table again
  test("174 keeps each Document's newest name row and indexes the lookups that read whole tables (#3989)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 174),
    );
    const nameRows: [string, string][] = [
      ["document-a", "harbour log"],
      ["document-b", "tide table"],
      ["document-a", "pier inventory"],
    ];
    for (const [id, text] of nameRows) {
      db.run("INSERT INTO document_names_fts (document_id, text) VALUES (?, ?)", [id, text]);
    }

    migrate(db);

    expect(db.all("SELECT document_id FROM document_name_rows ORDER BY document_id")).toEqual([
      { document_id: "document-a" },
      { document_id: "document-b" },
    ]);
    const named = (word: string) =>
      db.all("SELECT document_id FROM document_names_fts WHERE document_names_fts MATCH ?", [word]);
    expect(named("harbour")).toEqual([]);
    expect(named("pier")).toEqual([{ document_id: "document-a" }]);
    expect(named("tide")).toEqual([{ document_id: "document-b" }]);
    const plan = (sql: string) =>
      db
        .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
        .map((row) => row.detail)
        .join("\n");
    const oldVersions = plan(
      `SELECT 1 FROM document_pages dp JOIN documents d ON d.id = dp.document_id
       WHERE d.deleted_at IS NULL AND dp.content_hash IS NOT d.content_hash
       UNION ALL
       SELECT 1 FROM passages p JOIN documents d ON d.id = p.document_id
       WHERE d.deleted_at IS NULL AND p.deleted_at IS NOT NULL
         AND p.content_hash IS NOT d.content_hash
       LIMIT 1`,
    );
    expect(oldVersions).toContain("document_pages_by_any_version");
    expect(oldVersions).toContain("passages_dropped");
    expect(
      plan("DELETE FROM text_fingerprints WHERE document_id = ? AND content_hash = ?"),
    ).toContain("text_fingerprints_by_document");
    expect(
      plan(
        "SELECT 1 FROM documents WHERE linked_folder_id = ? AND relative_path = ? AND deleted_at IS NOT NULL",
      ),
    ).toContain("documents_removed_by_place");
    expect(
      plan(
        "SELECT 1 FROM document_groups WHERE document_id = ? AND content_hash IS ? AND deleted_at IS NOT NULL LIMIT 1",
      ),
    ).toContain("document_groups_let_go");
    db.close();
  });

  test("all pending migrations share one transaction", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    const one = { version: 1, description: "one", sql: "CREATE TABLE one (id TEXT) STRICT;" };
    const two = { version: 2, description: "two", sql: "CREATE TABLE two (id TEXT) STRICT;" };
    const three = { version: 3, description: "three", sql: "CREATE TABLE three (id TEXT) STRICT;" };
    migrate(db, [one]);
    let transactions = 0;
    const storage = {
      ...db,
      transaction<T>(fn: () => T): T {
        transactions++;
        return db.transaction(fn);
      },
    };

    migrate(storage, [one, two, three]);

    expect(transactions).toBe(1);
    expect(userVersion(db)).toBe(3);
    db.close();
  });

  test("an up-to-date database starts no transaction and writes nothing", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    const one = { version: 1, description: "one", sql: "CREATE TABLE one (id TEXT) STRICT;" };
    migrate(db, [one]);
    let transactions = 0;
    let writes = 0;
    const storage: Database = {
      ...db,
      exec(sql) {
        writes++;
        db.exec(sql);
      },
      run(sql, params) {
        writes++;
        db.run(sql, params);
      },
      transaction<T>(fn: () => T): T {
        transactions++;
        return db.transaction(fn);
      },
    };

    migrate(storage, [one]);

    expect({ transactions, writes }).toEqual({ transactions: 0, writes: 0 });
    expect(userVersion(db)).toBe(1);
    db.close();
  });

  test("a later migration's failure leaves the earlier version and no partial schema", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    const one = { version: 1, description: "one", sql: "CREATE TABLE one (id TEXT) STRICT;" };
    const two = { version: 2, description: "two", sql: "CREATE TABLE two (id TEXT) STRICT;" };
    const broken = {
      version: 3,
      description: "broken",
      sql: "CREATE TABLE three (id TEXT) STRICT; INSERT INTO missing_table VALUES (1);",
    };
    const four = { version: 4, description: "four", sql: "CREATE TABLE four (id TEXT) STRICT;" };
    migrate(db, [one]);

    expect(() => migrate(db, [one, two, broken, four])).toThrow();

    expect(userVersion(db)).toBe(1);
    expect(
      db
        .all<{ version: number }>("SELECT version FROM schema_migrations")
        .map((row) => row.version),
    ).toEqual([1]);
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'two'")).toBeUndefined();
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'three'")).toBeUndefined();
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'four'")).toBeUndefined();
    db.close();
  });

  test("a pre-wall Question backfills its Note or Conversation Folder", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 115),
    );
    const at = "2026-10-01T00:00:00.000Z";
    db.run(
      "INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["mind-a", "A", "A", "folder-a", at, at],
    );
    db.run(
      "INSERT INTO conversations (seq, id, title, auto_title, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [1, "conv-a", "", "", "folder-b", at, at],
    );
    db.run(
      "INSERT INTO conversation_messages (seq, id, conversation_id, position, kind, text, asked_from_mind_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [1, "q1", "conv-a", 1, "question", "First", "mind-a", at, at],
    );
    db.run(
      "INSERT INTO conversation_messages (seq, id, conversation_id, position, kind, text, asked_from_mind_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [2, "q2", "conv-a", 2, "question", "Second", null, at, at],
    );
    db.run(
      "INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["mind-b", "B", "B", null, at, at],
    );
    db.run(
      "INSERT INTO conversations (seq, id, title, auto_title, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [2, "conv-c", "", "", null, at, at],
    );
    db.run(
      "INSERT INTO conversation_messages (seq, id, conversation_id, position, kind, text, asked_from_mind_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [3, "q3", "conv-c", 1, "question", "Third", "mind-b", at, at],
    );
    db.run(
      "INSERT INTO conversation_messages (seq, id, conversation_id, position, kind, text, asked_from_mind_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [4, "q4", "conv-c", 2, "question", "Fourth", null, at, at],
    );

    migrate(db);

    expect(
      db.all<{ id: string; folder_asked_in: string | null }>(
        "SELECT id, folder_asked_in FROM conversation_messages ORDER BY seq",
      ),
    ).toEqual([
      { id: "q1", folder_asked_in: "folder-a" },
      { id: "q2", folder_asked_in: "folder-b" },
      { id: "q3", folder_asked_in: "" },
      { id: "q4", folder_asked_in: "" },
    ]);
    db.close();
  });

  test("arrivals, Linked folder links and turn-ons get their places in time order (#2370)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 132),
    );
    const at = (minute: string) => `2026-11-01T09:${minute}:00.000Z`;
    const arrival = (id: string, documentId: string, time: string) =>
      db.run(
        `INSERT INTO document_arrivals (id, document_id, arrived_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [id, documentId, time, time, time],
      );
    db.run(
      "INSERT INTO linked_folders (id, path, created_at, updated_at) VALUES (?, '/Users/a/Reports', ?, ?)",
      ["00000000-0000-4000-8000-000000000001", at("01"), at("01")],
    );
    // An unlinked folder from before: deleted rows keep no place, and the migration still runs.
    db.run(
      "INSERT INTO linked_folders (id, path, created_at, updated_at, deleted_at) VALUES (?, '/Users/a/Old', ?, ?, ?)",
      ["00000000-0000-4000-8000-000000000004", at("00"), at("00"), at("00")],
    );
    arrival("00000000-0000-4000-8000-000000000002", "document-a", at("02"));
    // A turn-on and an arrival in the same millisecond: the arrival counted as new (#2308).
    db.run(
      "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES ('d1', 'library', ?, ?, ?)",
      [
        JSON.stringify({ automaticSince: { "https://api.anthropic.com": at("03") } }),
        at("03"),
        at("03"),
      ],
    );
    arrival("00000000-0000-4000-8000-000000000003", "document-b", at("03"));

    migrate(db);

    expect(db.all("SELECT id, created_seq FROM linked_folders ORDER BY id")).toEqual([
      { id: "00000000-0000-4000-8000-000000000001", created_seq: 1 },
      { id: "00000000-0000-4000-8000-000000000004", created_seq: 0 },
    ]);
    expect(db.all("SELECT arrived_seq FROM document_arrivals ORDER BY arrived_seq")).toEqual([
      { arrived_seq: 2 },
      { arrived_seq: 4 },
    ]);
    const stored = JSON.parse(
      db.get<{ value: string }>(
        "SELECT value FROM device_settings WHERE key = 'library' AND deleted_at IS NULL",
      )?.value ?? "null",
    );
    expect(stored.automaticSinceSeq).toEqual({ "https://api.anthropic.com": 3 });
    expect(db.get("SELECT value FROM tagging_sequence")).toEqual({ value: 4 });
    db.close();
  });

  test("a turn-on kept before sequences existed gets its place from the consent it had (#2370)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 132),
    );
    const at = (minute: string) => `2026-11-01T09:${minute}:00.000Z`;
    db.run(
      `INSERT INTO data_flow_consents
         (id, flow, service_id, service_name, decision, data_kinds, created_at, updated_at)
       VALUES (?, 'tagging', 'https://api.anthropic.com', 'Anthropic', 'accepted', ?, ?, ?)`,
      ["00000000-0000-4000-8000-000000000001", '["document-excerpts"]', at("05"), at("05")],
    );
    db.run(
      "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES ('d1', 'library', ?, ?, ?)",
      [JSON.stringify({ automatic: true }), at("06"), at("06")],
    );
    db.run(
      `INSERT INTO document_arrivals (id, document_id, arrived_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      ["00000000-0000-4000-8000-000000000002", "document-a", at("07"), at("07"), at("07")],
    );

    migrate(db);

    const stored = JSON.parse(
      db.get<{ value: string }>(
        "SELECT value FROM device_settings WHERE key = 'library' AND deleted_at IS NULL",
      )?.value ?? "null",
    );
    expect(stored.automaticSinceSeq).toEqual({ "https://api.anthropic.com": 1 });
    expect(db.get("SELECT arrived_seq FROM document_arrivals")).toEqual({ arrived_seq: 2 });
    expect(db.get("SELECT value FROM tagging_sequence")).toEqual({ value: 2 });
    db.close();
  });

  test("a switch saved off keeps its settings exactly, with no turn-on place (#2370)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 132),
    );
    const at = "2026-11-01T09:00:00.000Z";
    const saved = JSON.stringify({ classifier: { kind: "automatic" }, automatic: false });
    db.run(
      "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES ('d1', 'library', ?, ?, ?)",
      [saved, at, at],
    );

    migrate(db);

    expect(
      db.get<{ value: string }>(
        "SELECT value FROM device_settings WHERE key = 'library' AND deleted_at IS NULL",
      )?.value,
    ).toBe(saved);
    db.close();
  });

  test("a profile with its automatic tagging turn-on order stored as JSON text keeps that order (#2370)", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 144),
    );
    const origin = "https://api.anthropic.com";
    const at = "2026-11-01T09:03:00.000Z";
    const settings = { automatic: true, automaticSince: { [origin]: at } };
    db.run(
      "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES ('d1', 'library', ?, ?, ?)",
      [JSON.stringify({ ...settings, automaticSinceSeq: JSON.stringify({ [origin]: 3 }) }), at, at],
    );

    migrate(db);

    expect(
      JSON.parse(
        db.get<{ value: string }>("SELECT value FROM device_settings WHERE key = 'library'")
          ?.value ?? "null",
      ),
    ).toEqual({
      ...settings,
      automaticSinceSeq: { [origin]: 3 },
    });
    db.close();
  });
});

describe("Folders inside Folders (#246)", () => {
  test("a Folder made before the migration starts at the top level, and its column is there after it", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    migrate(
      db,
      migrations.filter((migration) => migration.version < 124),
    );
    const at = "2026-10-30T09:00:00.000Z";
    db.run(
      "INSERT INTO library_groups (id, name, description, counts_own_files, keep_inside, created_at, updated_at) VALUES (?, ?, '', 0, 0, ?, ?)",
      ["folder-a", "Thesis", at, at],
    );

    migrate(db);

    expect(
      db.get<{ parent_id: string | null }>(
        "SELECT parent_id FROM library_groups WHERE id = 'folder-a'",
      ),
    ).toEqual({ parent_id: null });
    db.run(
      "INSERT INTO library_groups (id, name, description, parent_id, counts_own_files, keep_inside, created_at, updated_at) VALUES (?, ?, '', ?, 0, 0, ?, ?)",
      ["folder-b", "Chapter 2", "folder-a", at, at],
    );
    expect(
      db.all<{ id: string; parent_id: string | null }>(
        "SELECT id, parent_id FROM library_groups ORDER BY id",
      ),
    ).toEqual([
      { id: "folder-a", parent_id: null },
      { id: "folder-b", parent_id: "folder-a" },
    ]);
    db.close();
  });
});

describe("DeepSeek model ids (#2567)", () => {
  test("a saved old id moves to deepseek-flash, and another provider's choice stays", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    const deepseekMigration = migrations.find((migration) =>
      migration.description.includes("DeepSeek"),
    );
    if (!deepseekMigration) throw new Error("The DeepSeek migration isn't in the list.");
    migrate(
      db,
      migrations.filter((migration) => migration.version < deepseekMigration.version),
    );
    const at = "2026-11-05T09:00:00.000Z";
    const deepseek = "00000000-0000-4000-8000-0000000000d5";
    const openai = "00000000-0000-4000-8000-0000000000a1";
    db.run(
      "INSERT INTO chat_providers (id, kind, base_url, catalog_id, endpoint, created_at, updated_at) VALUES (?, 'deepseek', NULL, 'deepseek', NULL, ?, ?)",
      [deepseek, at, at],
    );
    db.run(
      "INSERT INTO chat_providers (id, kind, base_url, catalog_id, endpoint, created_at, updated_at) VALUES (?, 'openai', NULL, 'openai', NULL, ?, ?)",
      [openai, at, at],
    );
    const setting = (id: string, key: string, providerId: string, modelId: string) =>
      db.run(
        "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [id, key, JSON.stringify({ providerId, modelId }), at, at],
      );
    setting("s1", "chatModel", deepseek, "deepseek-v4-flash");
    setting("s2", "quickTasksModel", deepseek, "deepseek-v4-flash-vision-exp");
    setting("s3", "imageModel", openai, "deepseek-v4-flash");
    db.run(
      "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES (?, 'lastChatModel', ?, ?, ?)",
      ["d1", JSON.stringify({ providerId: deepseek, modelId: "deepseek-v4-flash" }), at, at],
    );

    migrate(db);

    const value = (table: "user_settings" | "device_settings", key: string) =>
      JSON.parse(
        db.get<{ value: string }>(`SELECT value FROM ${table} WHERE key = ?`, [key])?.value ??
          "null",
      );
    expect(value("user_settings", "chatModel")).toEqual({
      providerId: deepseek,
      modelId: "deepseek-flash",
    });
    expect(value("user_settings", "quickTasksModel")).toEqual({
      providerId: deepseek,
      modelId: "deepseek-flash",
    });
    expect(value("user_settings", "imageModel")).toEqual({
      providerId: openai,
      modelId: "deepseek-v4-flash",
    });
    expect(value("device_settings", "lastChatModel")).toEqual({
      providerId: deepseek,
      modelId: "deepseek-flash",
    });
    db.close();
  });

  test("a saved DeepSeek image choice moves to deepseek-flash too", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    const deepseekMigration = migrations.find((migration) =>
      migration.description.includes("DeepSeek"),
    );
    if (!deepseekMigration) throw new Error("The DeepSeek migration isn't in the list.");
    migrate(
      db,
      migrations.filter((migration) => migration.version < deepseekMigration.version),
    );
    const at = "2026-11-05T09:00:00.000Z";
    const deepseek = "00000000-0000-4000-8000-0000000000d5";
    db.run(
      "INSERT INTO chat_providers (id, kind, base_url, catalog_id, endpoint, created_at, updated_at) VALUES (?, 'deepseek', NULL, 'deepseek', NULL, ?, ?)",
      [deepseek, at, at],
    );
    db.run(
      "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES ('s1', 'imageModel', ?, ?, ?)",
      [JSON.stringify({ providerId: deepseek, modelId: "deepseek-v4-flash" }), at, at],
    );

    migrate(db);

    expect(
      JSON.parse(
        db.get<{ value: string }>("SELECT value FROM user_settings WHERE key = 'imageModel'")
          ?.value ?? "null",
      ),
    ).toEqual({ providerId: deepseek, modelId: "deepseek-flash" });
    db.close();
  });

  test("malformed saved preferences don't stop the migration and stay for the settings fallback", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "test.db"));
    const deepseekMigration = migrations.find((migration) =>
      migration.description.includes("DeepSeek"),
    );
    if (!deepseekMigration) throw new Error("The DeepSeek migration isn't in the list.");
    migrate(
      db,
      migrations.filter((migration) => migration.version < deepseekMigration.version),
    );
    const at = "2026-11-05T09:00:00.000Z";
    db.run(
      "INSERT INTO chat_providers (id, kind, base_url, catalog_id, endpoint, created_at, updated_at) VALUES (?, 'deepseek', NULL, 'deepseek', NULL, ?, ?)",
      ["00000000-0000-4000-8000-0000000000d5", at, at],
    );
    db.run(
      "INSERT INTO user_settings (id, key, value, created_at, updated_at) VALUES ('s1', 'chatModel', '{', ?, ?)",
      [at, at],
    );
    db.run(
      "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES ('d1', 'lastChatModel', '{', ?, ?)",
      [at, at],
    );

    expect(() => migrate(db)).not.toThrow();
    expect(
      db.get<{ value: string }>("SELECT value FROM user_settings WHERE key = 'chatModel'")?.value,
    ).toBe("{");
    expect(
      db.get<{ value: string }>("SELECT value FROM device_settings WHERE key = 'lastChatModel'")
        ?.value,
    ).toBe("{");
    db.close();
  });
});
