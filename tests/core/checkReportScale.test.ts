import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { PassageStatements } from "../../src/core/agents/passageStatements";
import { resolveCheckTaskPassages } from "../../src/core/agents/workbookRowPassages";
import { ALL_SHARED_ID } from "../../src/core/api";
import { checkKeywordSearch } from "../../src/core/documents/checkSearch";
import { openDatabase } from "../../src/core/storage";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { replyingModel } from "../helpers/models";

test("repeated report_check calls reuse cached library lists, search scope, and settings while invalidating on writes", async () => {
  let systemLanguagesCalls = 0;
  const { core } = await startAgentsCore(replyingModel(), {
    systemLanguages: () => {
      systemLanguagesCalls += 1;
      return ["en-US"];
    },
  });
  await core.setAgentsEnabled(true);
  const folder = await createSourceFolder();
  const paths: string[] = [];
  for (let i = 1; i <= 10; i++) {
    paths.push(
      await writeSourceFile(
        folder,
        `Quay log ${i}.md`,
        `# Quay log ${i}\n\nBerth ${i} handled ${100 + i} vessels during the harbour survey.`,
      ),
    );
  }
  const docs = await addAndProcess(core, paths);
  const group = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.moveToFolder({
    folderId: group.id,
    documentIds: docs.map((doc) => doc.id),
  });

  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const created = await agent.callTool({
    name: "create_mind",
    arguments: {
      title: "Harbour summary",
      folderId: group.id,
      markdown: [
        "Berth 1 handled 101 vessels during the harbour survey.",
        "Berth 2 handled 102 vessels during the harbour survey.",
        "Berth 3 handled 103 vessels during the harbour survey.",
        "Berth 4 handled 104 vessels during the harbour survey.",
      ].join("\n\n"),
    },
  });
  expect(created.isError, JSON.stringify(created.content)).not.toBe(true);
  const mindId = (created.structuredContent as { mindId: string }).mindId;

  const start = await agent.callTool({
    name: "check_mind_yourself",
    arguments: { mindId },
  });
  expect(start.isError, JSON.stringify(start.content)).not.toBe(true);
  const task1 = (start.structuredContent as { task: string; sentences: { n: number }[] }).task;
  const firstBatch = (start.structuredContent as { sentences: { n: number }[] }).sentences;
  expect(firstBatch.length).toBeGreaterThan(0);

  // Prime any first-call caches before measuring steady-state report_check reads.
  const firstReport = await agent.callTool({
    name: "report_check",
    arguments: {
      mindId,
      task: task1,
      results: firstBatch
        .slice(0, 1)
        .map(({ n }) => ({ n, verdict: "not found", reason: "Not in source." })),
    },
  });
  expect(firstReport.isError, JSON.stringify(firstReport.content)).not.toBe(true);

  const ranSql: string[] = [];
  const origAll = StatementSync.prototype.all;
  const origGet = StatementSync.prototype.get;
  const allSpy = vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origAll>
  ) {
    ranSql.push(this.sourceSQL);
    return origAll.apply(this, args);
  });
  const getSpy = vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origGet>
  ) {
    ranSql.push(this.sourceSQL);
    return origGet.apply(this, args);
  });

  try {
    const secondReport = await agent.callTool({
      name: "report_check",
      arguments: {
        mindId,
        task: task1,
        results: firstBatch
          .slice(1, 2)
          .map(({ n }) => ({ n, verdict: "not found", reason: "Not in source." })),
      },
    });
    expect(secondReport.isError, JSON.stringify(secondReport.content)).not.toBe(true);
  } finally {
    allSpy.mockRestore();
    getSpy.mockRestore();
  }

  // With the Library unchanged, steady-state report_check must not rescan document_groups,
  // re-query user_settings/device_settings on every translation, or re-run json_each on documents.
  const assignmentScans = ranSql.filter((sql) => /\bFROM\s+document_groups\b/i.test(sql));
  const settingsScans = ranSql.filter((sql) =>
    /\bFROM\s+(user_settings|device_settings)\b/i.test(sql),
  );
  const scopedDocScans = ranSql.filter(
    (sql) => /\bFROM\s+documents\b/i.test(sql) && /\bjson_each\b/i.test(sql),
  );
  expect(assignmentScans, assignmentScans.join("\n---\n")).toHaveLength(0);
  expect(settingsScans, settingsScans.join("\n---\n")).toHaveLength(0);
  expect(scopedDocScans, scopedDocScans.join("\n---\n")).toHaveLength(0);

  // Cache must invalidate immediately when a Document, Folder, or Note changes.
  const firstDoc = docs[0];
  expect(firstDoc).toBeDefined();
  if (!firstDoc) return;
  const versionBefore = await core.libraryListsVersion(mindId);
  await core.renameDocument(firstDoc.id, "Renamed quay log 1.md");
  const versionAfterRename = await core.libraryListsVersion(mindId);
  expect(versionAfterRename).not.toBe(versionBefore);

  await core.updateLibraryGroup(group.id, { name: "North Harbour", description: "" });
  const versionAfterFolderRename = await core.libraryListsVersion(mindId);
  expect(versionAfterFolderRename).not.toBe(versionAfterRename);

  await core.createMind({ title: "Second note", folderId: group.id });
  const versionAfterMind = await core.libraryListsVersion(mindId);
  expect(versionAfterMind).not.toBe(versionAfterFolderRename);

  // Calling getSettings repeatedly reads systemLanguages at most once per get(), and settings
  // updates are reflected immediately.
  const callsBefore = systemLanguagesCalls;
  await core.getSettings();
  expect(systemLanguagesCalls - callsBefore).toBeLessThanOrEqual(1);
  await core.updateSettings({ user: { language: "zh-CN" } });
  const updated = await core.getSettings();
  expect(updated.language).toBe("zh-CN");
  const callsWhenExplicit = systemLanguagesCalls;
  await core.getSettings();
  expect(systemLanguagesCalls).toBe(callsWhenExplicit);
});

test("checkKeywordSearch skips the passages JOIN for wide scopes while still excluding out-of-scope Documents", async () => {
  const dir = await createTempDataFolder();
  const core = startCore(dir);
  const folder = await createSourceFolder();
  const paths: string[] = [];
  for (let i = 1; i <= 6; i++) {
    paths.push(
      await writeSourceFile(folder, `Log ${i}.txt`, `Harbour quay cargo report ${i} north berth`),
    );
  }
  const docs = await addAndProcess(core, paths);
  await core.close();

  const db = openDatabase(`${dir}/incarnamind.db`);
  try {
    // 5 of 6 Documents in scope (wide scope): must exclude docs[5] without running JOIN passages.
    const wideIds = docs.slice(0, 5).map((doc) => doc.id);
    const sixthDoc = docs[5];
    expect(sixthDoc).toBeDefined();
    if (!sixthDoc) return;
    const excludedSeq = db.get<{ seq: number }>(
      "SELECT seq FROM passages WHERE document_id = ? AND deleted_at IS NULL",
      [sixthDoc.id],
    )?.seq;
    expect(excludedSeq).toBeDefined();

    const iterSql: string[] = [];
    const origIterate = StatementSync.prototype.iterate;
    const iterSpy = vi.spyOn(StatementSync.prototype, "iterate").mockImplementation(function (
      this: StatementSync,
      ...args: Parameters<typeof origIterate>
    ) {
      iterSql.push(this.sourceSQL);
      return origIterate.apply(this, args);
    });
    let wideHits: number[];
    try {
      wideHits = checkKeywordSearch(db, "harbour quay cargo report", 10, wideIds);
    } finally {
      iterSpy.mockRestore();
    }
    expect(wideHits.length).toBe(5);
    expect(wideHits).not.toContain(excludedSeq);
    expect(iterSql.some((sql) => /\bJOIN\s+passages\b/i.test(sql))).toBe(false);
  } finally {
    db.close();
  }
});

test("resolveCheckTaskPassages yields to the event loop between slow sentence searches", async () => {
  let timerFiredBefore = -1;
  let completedSearches = 0;
  setTimeout(() => {
    timerFiredBefore = completedSearches;
  }, 0);

  const sentences = Array.from({ length: 6 }, (_, i) => ({
    n: i + 1,
    text: `Sentence ${i + 1} about the north quay cargo tally.`,
  }));

  await resolveCheckTaskPassages(sentences, {
    scope: ["doc-1"],
    frameById: new Map(),
    search: async () => {
      // Simulate a 20 ms synchronous SQLite FTS search inside a keyword-only search call.
      const until = Date.now() + 20;
      while (Date.now() < until) {
        // busy wait
      }
      completedSearches += 1;
      return [];
    },
    windowFor: () => ({ start: 0, end: 10, location: null }),
    locationOf: () => undefined,
    passagesOf: () => [],
    statements: new PassageStatements(),
    refreshScope: () => ({
      inScope: new Set(["doc-1"]),
      formatWindow: () => ({
        passageId: "p-1",
        documentId: "doc-1",
        document: "Log.txt",
        location: null,
        text: "text",
      }),
      resolveCited: (list) => list.map((sentence) => ({ sentence, cited: [], cites: [] })),
    }),
  });

  // The pending macrotask timer must run before all 6 slow searches finish, proving we yielded.
  expect(timerFiredBefore).toBeGreaterThanOrEqual(0);
  expect(timerFiredBefore).toBeLessThan(6);
});

test("documents.getMany batches lookups instead of querying one row per Document", async () => {
  const { core } = await startAgentsCore(replyingModel());
  await core.setAgentsEnabled(true);
  const folder = await createSourceFolder();
  const paths: string[] = [];
  for (let i = 1; i <= 15; i++) {
    paths.push(await writeSourceFile(folder, `Note ${i}.md`, `# Note ${i}\n\nBody ${i}.`));
  }
  const docs = await addAndProcess(core, paths);
  const group = await core.createLibraryGroup({ name: "Archive", description: "" });
  await core.moveToFolder({
    folderId: group.id,
    documentIds: docs.map((doc) => doc.id),
  });
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const created = await agent.callTool({
    name: "create_mind",
    arguments: { title: "Overview", folderId: group.id, markdown: "Body 1 is stated." },
  });
  const mindId = (created.structuredContent as { mindId: string }).mindId;
  const getSql: string[] = [];
  const origGet = StatementSync.prototype.get;
  const getSpy = vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
    this: StatementSync,
    ...args: Parameters<typeof origGet>
  ) {
    getSql.push(this.sourceSQL);
    return origGet.apply(this, args);
  });
  try {
    // Exercise workWall.searchedScope -> documents.getMany(folderDocIds) during check_mind_yourself.
    const checked = await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } });
    expect(checked.isError).not.toBe(true);
    const content = checked.structuredContent as { sentences?: unknown[] } | undefined;
    expect(content?.sentences?.length ?? 0).toBeGreaterThan(0);
  } finally {
    getSpy.mockRestore();
  }
  const singleDocLookups = getSql.filter((sql) =>
    /\bFROM\s+documents\s+WHERE\s+id\s*=\s*\?\s+AND\s+deleted_at\s+IS\s+NULL\b/i.test(sql),
  );
  expect(singleDocLookups.length).toBeLessThan(5);
});

test("cachedSystemLanguages reuses the OS language list within its TTL and refreshes afterwards", async () => {
  const { cachedSystemLanguages } = await import("../../src/main/userName");
  let now = 1_000_000;
  const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    let reads = 0;
    let current: readonly string[] = ["en-US"];
    const read = cachedSystemLanguages(() => {
      reads += 1;
      return current;
    }, 50);
    expect(read()).toEqual(["en-US"]);
    now += 40;
    expect(read()).toEqual(["en-US"]);
    expect(reads).toBe(1);
    current = ["zh-CN"];
    now += 20;
    expect(read()).toEqual(["zh-CN"]);
    expect(reads).toBe(2);
    // Backward clock jump must invalidate rather than serving indefinitely.
    current = ["fr-FR"];
    now -= 100;
    expect(read()).toEqual(["fr-FR"]);
    expect(reads).toBe(3);
  } finally {
    nowSpy.mockRestore();
  }
});

test("libraryListsVersion updates when a Note starts citing an example Document", async () => {
  const { randomUUID } = await import("node:crypto");
  const { connectToMind } = await import("../helpers/mindClient");
  const { writeMind } = await import("../helpers/minds");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const userPath = await writeSourceFile(folder, "User file.md", "# User\n\nUser fact.");
  const core = startCore(dir, {
    paths: { dataDir: dir, examples: join(process.cwd(), "resources/examples") },
  });
  try {
    const made = await core.createExamples();
    await addAndProcess(core, [userPath]);
    const exampleDocs = await vi.waitFor(
      async () => {
        const read = await core.listDocuments({ linkedFolderId: made.linkedFolderId ?? "" });
        expect(read.length).toBeGreaterThan(0);
        expect(read.every((each) => each.status === "ready")).toBe(true);
        return read;
      },
      { timeout: 30_000 },
    );
    const exampleDoc = exampleDocs[0];
    expect(exampleDoc).toBeDefined();
    if (!exampleDoc) return;

    const note = await core.createMind({ title: "My Note" });
    const client = await connectToMind(core, note.id);
    const p1 = {
      type: "paragraph",
      attrs: { id: randomUUID() },
      content: [{ type: "text", text: "First line stays unchanged." }],
    };
    writeMind(client, [p1]);
    await client.settled();

    const versionBefore = await core.libraryListsVersion(note.id);
    writeMind(client, [
      p1,
      {
        type: "paragraph",
        attrs: { id: randomUUID() },
        content: [
          { type: "text", text: "Second line cites example " },
          {
            type: "citation",
            attrs: {
              id: randomUUID(),
              documentId: exampleDoc.id,
              contentHash: exampleDoc.contentHash,
              quote: "example quote",
            },
          },
          { type: "text", text: "." },
        ],
      },
    ]);
    await client.settled();
    const versionAfter = await core.libraryListsVersion(note.id);
    expect(versionAfter).not.toBe(versionBefore);
  } finally {
    await core.close();
  }
});

test("metadataCache hasText matches failedNow on failed re-reads and fileNames ignores soft-deleted web_pages", async () => {
  const { createDocumentMetadataCache } = await import("../../src/core/documents/metadataCache");
  const dir = await createTempDataFolder();
  const core = startCore(dir);
  await core.close();
  const db = openDatabase(join(dir, "incarnamind.db"));
  try {
    const at = new Date().toISOString();
    // Document with status='ready' + failure_reason='corrupt' (failedNow === true).
    db.run(
      `INSERT INTO documents (id, content_hash, name, kind, size, status, failure_reason, path, created_at, updated_at)
       VALUES ('d-corrupt', 'h1', 'Broken', 'pdf', 100, 'ready', 'corrupt', '/tmp/Broken.pdf', ?, ?)`,
      [at, at],
    );
    // Web Document whose only web_pages row is soft-deleted (doc.web === null -> fileName should still show).
    db.run(
      `INSERT INTO documents (id, content_hash, name, kind, size, status, path, created_at, updated_at)
       VALUES ('d-web', 'h2', 'SavedPage', 'web', 100, 'ready', '/tmp/SavedPage.html', ?, ?)`,
      [at, at],
    );
    db.run(
      `INSERT INTO web_pages (id, document_id, content_hash, address, site_name, fetched_at, created_at, updated_at, deleted_at)
       VALUES ('wp-1', 'd-web', 'h2', 'https://example.com', 'example.com', ?, ?, ?, ?)`,
      [at, at, at, at],
    );
    const cache = createDocumentMetadataCache(db);
    expect(cache.hasText(["d-corrupt"])).toBe(false);
    expect(cache.fileNames(["d-web"]).get("d-web")).toBe("SavedPage.html");
  } finally {
    db.close();
  }
});

test("documentDataStamp watches processing_version and readCache excludes staged Documents from searchable while counting them as reading", async () => {
  const { documentDataStamp } = await import("../../src/core/documents/searchCatalog");
  const { createDocumentReadCache } = await import("../../src/core/documents/searchableCache");
  const { checkKeywordSearch } = await import("../../src/core/documents/checkSearch");
  const { isSource } = await import("../../src/core/documents/sources");
  const dir = await createTempDataFolder();
  const folder = await createSourceFolder();
  const fileA = await writeSourceFile(folder, "ReadyA.txt", "Token StagingCacheCheck991 in A.");
  const fileB = await writeSourceFile(folder, "StagedB.txt", "Token StagingCacheCheck991 in B.");

  const core = startCore(dir);
  try {
    const [docA, docB] = await addAndProcess(core, [fileA, fileB]);
    expect(docA).toBeDefined();
    expect(docB).toBeDefined();
    if (!docA || !docB) return;

    const db = openDatabase(join(dir, "incarnamind.db"));
    try {
      const readCache = createDocumentReadCache(db, {
        searchable: (ids) => ({
          where: `d.deleted_at IS NULL AND d.file_status <> 'missing' AND ${isSource("d")}
            AND d.processing_version != 0
            AND EXISTS (SELECT 1 FROM passages p WHERE p.document_id = d.id AND p.deleted_at IS NULL)
            ${ids ? "AND d.id IN (SELECT value FROM json_each(?))" : ""}`,
          params: ids ? [JSON.stringify(ids)] : [],
        }),
        readSpeakers: () => null,
      });

      const stampBefore = documentDataStamp(db);
      expect(readCache.searchableCount()).toBe(2);
      expect(readCache.unsearchable()).toEqual({ reading: 0, unreadable: 0 });

      // Transition docB into mid-staging (processing_version = 0) while its Passages exist.
      db.run("UPDATE documents SET status = 'extracting', processing_version = 0 WHERE id = ?", [
        docB.id,
      ]);
      const stampStaged = documentDataStamp(db);
      expect(stampStaged).not.toBe(stampBefore);

      // Caches must invalidate immediately: docB excluded from searchable, counted as reading in unsearchable.
      expect(readCache.searchableCount()).toBe(1);
      expect(readCache.searchableIds(undefined)).toEqual([docA.id]);
      expect(readCache.searchableBySize(undefined).map((row) => row.id)).toEqual([docA.id]);
      expect(readCache.unsearchable()).toEqual({ reading: 1, unreadable: 0 });
      expect(readCache.unsearchable([docB.id])).toEqual({ reading: 1, unreadable: 0 });
      const hitSeqs = checkKeywordSearch(db, "StagingCacheCheck991", 10);
      expect(hitSeqs).toHaveLength(1);
      const hitDoc = db.get<{ document_id: string }>(
        "SELECT document_id FROM passages WHERE seq = ?",
        [hitSeqs[0] as number],
      );
      expect(hitDoc?.document_id).toBe(docA.id);

      // Transition docB back to finalized (processing_version = 1): stamp advances again and docB is searchable.
      db.run("UPDATE documents SET status = 'ready', processing_version = 1 WHERE id = ?", [
        docB.id,
      ]);
      expect(documentDataStamp(db)).not.toBe(stampStaged);
      expect(readCache.searchableCount()).toBe(2);
      expect(readCache.unsearchable()).toEqual({ reading: 0, unreadable: 0 });
    } finally {
      db.close();
    }
  } finally {
    await core.close();
  }
});
