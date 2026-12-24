/**
 * Documents added since a Mind's checks (#993): the checks found unsupported or not checked are
 * offered again, for Documents added to the scope they used, and one with evidence only for a
 * Document that shares the text of what it rests on; Check again checks only those, each in its
 * scope.
 */
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import {
  type CheckMindInput,
  DATABASE_FILE,
  MIND_SETTINGS_FIELD,
  type MindCheckRun,
} from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { CHECK_READS, MIND_CHECK_KEY, mindCheckOf } from "../../src/shared/mindCheck";
import { setMindScope } from "../../src/shared/mindScope";
import { checkGenerate, checkReply, isCheckRun, type Plan } from "../helpers/checks";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { appendParagraph, connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";

const MOON = "Spring tides come at new and full moon.";
const YEARLY = "Harbours publish the times of high water every year.";
const PENGUINS = "Penguins nest on the cliffs above the harbour.";
const PUFFINS = "Puffins dig their burrows in the turf.";
const WEEKLY = "The harbour office publishes the times of high water every week.";

const text = (value: string): JSONContent => ({ type: "text", text: value });

/** Enough text for a Document to be told as another's newer version. */
const QUAY = Array.from(
  { length: 8 },
  (_, at) => `Lamp number ${at + 1} on the quay is lit at dusk by the night crew.`,
).join("\n\n");

async function setUp(more = "") {
  const plans: Record<string, Plan> = {
    [MOON]: { verdict: "supported", quote: MOON },
    [YEARLY]: {
      verdict: "contradicted",
      quote: WEEKLY,
      says: "The harbour office says every week, not every year.",
    },
    [PENGUINS]: { verdict: "unsupported" },
    [PUFFINS]: { verdict: "unsupported" },
  };
  const calls: ModelCall[] = [];
  const model = scriptedModel(
    (call) => {
      calls.push(call);
      return checkReply(call, plans);
    },
    { generate: checkGenerate(plans) },
  );
  const clock = manualClock("2026-10-02T14:20:00.000Z");
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, {
    createChatModel: scriptedModels(model).createChatModel,
    now: clock.now,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createTempDataFolder();
  const add = async (name: string, contents: string) => {
    const [document] = await addAndProcess(core, [await writeSourceFile(sources, name, contents)]);
    if (!document) throw new Error(`${name} wasn't added.`);
    return document;
  };
  const tides = await add("Tides.md", `# Tides\n\n${MOON}\n\n${WEEKLY}\n${more}`);
  const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
  await core.moveToFolder({ documentIds: [tides.id], folderId: folder.id });
  const mind = await core.createMind({ title: "Harbour notes", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    { type: "paragraph", attrs: { id: "one" }, content: [text(`${MOON} ${YEARLY} ${PENGUINS}`)] },
    { type: "paragraph", attrs: { id: "two" }, content: [text(PUFFINS)] },
  ]);
  await client.settled();
  const checkRuns = () => calls.filter((call) => isCheckRun(call) && call.fresh);
  return {
    core,
    client,
    clock,
    plans,
    add,
    dataDir,
    mindId: mind.id,
    folderId: folder.id,
    checkRuns,
  };
}

const request = (mindId: string, mode: CheckMindInput["mode"]): CheckMindInput => ({
  requestId: `run-${mode}`,
  mindId,
  mode,
});

const checksIn = async (client: Awaited<ReturnType<typeof setUp>>["client"]) => {
  await client.settled();
  return claimSpans(readMind(client), null).map((span) => ({
    sentence: span.sentence.text.trim(),
    id: span.check.id,
    state: span.check.state,
    widened: span.check.scope.widened,
  }));
};

async function statementsUntilAnswered(ask: () => Promise<unknown>): Promise<string[]> {
  const ran: string[] = [];
  const all = StatementSync.prototype.all;
  const get = StatementSync.prototype.get;
  const spies = [
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (
      this: StatementSync,
      ...args: Parameters<typeof all>
    ) {
      ran.push(this.sourceSQL);
      return all.apply(this, args);
    }),
    vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
      this: StatementSync,
      ...args: Parameters<typeof get>
    ) {
      ran.push(this.sourceSQL);
      return get.apply(this, args);
    }),
  ];
  try {
    await ask();
    return ran;
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe("Documents added since a Mind's checks", () => {
  // protects=#5003: checking again for Documents added since reads no sentence without a check, so it doesn't count as having read the Note; fails_when=after it, a Note last checked by an older release calls its sentences new
  test("Check again for them leaves how much of the Note was read as the last check has it", async () => {
    const { core, client, clock, add, mindId, folderId } = await setUp();
    const colony = await add("Colony.md", `# Colony\n\n${PENGUINS}\n`);
    await core.checkMind(request(mindId, "all"));
    await client.settled();
    expect(mindCheckOf(client.doc)?.reads).toBe(CHECK_READS);

    const settings = client.doc.getMap(MIND_SETTINGS_FIELD);
    const { reads: _, ...older } = settings.get(MIND_CHECK_KEY) as MindCheckRun;
    settings.set(MIND_CHECK_KEY, older);
    await client.settled();
    clock.advance(60_000);
    await core.moveToFolder({ documentIds: [colony.id], folderId });
    clock.advance(60_000);
    expect(await core.checkMind(request(mindId, "added"))).toMatchObject({ checked: 2 });
    await client.settled();
    expect(mindCheckOf(client.doc)?.at).not.toBe(older.at);
    expect(mindCheckOf(client.doc)?.reads).toBeUndefined();
  });

  test("only an unsupported check is offered, for a Document filed into its Folder since, and Check again checks it alone", async () => {
    const { core, client, clock, plans, add, mindId, folderId, checkRuns } = await setUp();
    const colony = await add("Colony.md", `# Colony\n\n${PENGUINS}\n`);
    clock.advance(60_000);
    await core.checkMind(request(mindId, "all"));
    const checked = await checksIn(client);
    expect(checked.map((each) => [each.sentence, each.state])).toEqual([
      [MOON, "supported"],
      [YEARLY, "contradicted"],
      [PENGUINS, "unsupported"],
      [PUFFINS, "unsupported"],
    ]);
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);

    clock.advance(60_000);
    await add("Seabirds.md", `# Seabirds\n\n${PENGUINS}\n`);
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);
    expect(await core.planMindCheck(mindId, "added")).toEqual({ kind: "nothing" });

    clock.advance(60_000);
    await core.moveToFolder({ documentIds: [colony.id], folderId });
    const unsupported = checked.filter((each) => each.state === "unsupported");
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual(
      unsupported.map((each) => ({ checkId: each.id, documentIds: [colony.id] })),
    );
    expect(await core.planMindCheck(mindId, "added")).toEqual({
      kind: "ready",
      sentences: 2,
      findsClaims: false,
      inFolder: true,
      model: (await core.getSettings()).user.chatModel,
    });

    plans[PENGUINS] = { verdict: "supported", quote: PENGUINS };
    const before = checkRuns().length;
    clock.advance(60_000);
    expect(await core.checkMind(request(mindId, "added"))).toMatchObject({
      kind: "checked",
      sentences: 2,
      checked: 2,
    });
    expect(checkRuns().length - before).toBe(2);
    const after = await checksIn(client);
    expect(after.map((each) => [each.sentence, each.state])).toEqual([
      [MOON, "supported"],
      [YEARLY, "contradicted"],
      [PENGUINS, "supported"],
      [PUFFINS, "unsupported"],
    ]);
    expect(after.slice(0, 2).map((each) => each.id)).toEqual(checked.slice(0, 2).map((e) => e.id));
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);
  });

  test("a Document that shares the text of the one a result rests on asks that result again too, in a Note and in a file", async () => {
    const { core, client, clock, add, mindId, folderId, checkRuns } = await setUp(`\n${QUAY}\n`);
    const file = await add("Report.md", `${MOON}\n\n${PENGUINS}\n`);
    await core.moveToFolder({ documentIds: [file.id], folderId });
    clock.advance(60_000);
    await core.checkMind(request(mindId, "all"));
    const item = { kind: "file", documentId: file.id } as const;
    expect(await core.checkItem({ item })).toMatchObject({ kind: "app" });
    const { targetId } = (await core.checkStates([item]))[0] ?? {};
    if (!targetId) throw new Error("The file wasn't checked.");
    clock.advance(60_000);

    const newer = await add("Tides 2027.md", `# Tides\n\n${MOON}\n\n${QUAY}\n`);
    await core.moveToFolder({ documentIds: [newer.id], folderId });
    const checked = await checksIn(client);
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual(
      checked.map((each) => ({ checkId: each.id, documentIds: [newer.id] })),
    );
    expect(await core.documentsAddedSinceChecks(targetId)).toHaveLength(2);

    const before = checkRuns().length;
    expect(await core.checkMind(request(mindId, "added"))).toMatchObject({ checked: 4 });
    expect(checkRuns().length - before).toBe(4);
    const press = async (more: { added?: boolean }) => {
      const made = checkRuns().length;
      await core.checkItem({ item, ...more });
      return checkRuns().length - made;
    };
    expect(await press({})).toBe(0);
    clock.advance(60_000);
    expect(await press({ added: true })).toBe(2);
    expect(await core.documentsAddedSinceChecks(targetId)).toEqual([]);
  });

  test("a check made in every Document counts a Document added anywhere, and is checked again in every Document", async () => {
    const { core, client, clock, add, mindId } = await setUp();
    await core.checkMind({ ...request(mindId, "all"), allDocuments: true });
    const checked = await checksIn(client);
    expect(checked.every((each) => each.widened)).toBe(true);

    clock.advance(60_000);
    const elsewhere = await add("Seabirds.md", `# Seabirds\n\n${PENGUINS}\n`);
    const unsupported = checked.filter((each) => each.state === "unsupported");
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual(
      unsupported.map((each) => ({ checkId: each.id, documentIds: [elsewhere.id] })),
    );
    expect(await core.planMindCheck(mindId, "added")).toMatchObject({
      kind: "ready",
      inFolder: false,
    });
    clock.advance(60_000);
    await core.checkMind(request(mindId, "added"));
    const after = await checksIn(client);
    expect(after.filter((each) => each.sentence === PENGUINS || each.sentence === PUFFINS)).toEqual(
      [
        expect.objectContaining({ state: "unsupported", widened: true }),
        expect.objectContaining({ state: "unsupported", widened: true }),
      ],
    );
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);
  });

  test("a Document moved into one of several Folders a check searched counts from then", async () => {
    const { core, client, clock, add, mindId, folderId } = await setUp();
    const other = await core.createLibraryGroup({ name: "Colonies", description: "" });
    const outside = await core.createLibraryGroup({ name: "Elsewhere", description: "" });
    const colony = await add("Colony.md", `# Colony\n\n${PENGUINS}\n`);
    await core.moveToFolder({ documentIds: [colony.id], folderId: outside.id });
    setMindScope(client.doc, { folderIds: [folderId, other.id], tagIds: [], documentIds: [] });
    await client.settled();
    await core.checkMind(request(mindId, "all"));
    clock.advance(60_000);
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);
    await core.moveToFolder({ documentIds: [colony.id], folderId: other.id });
    const checks = await checksIn(client);
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual(
      checks
        .filter(({ state }) => state === "unsupported")
        .map(({ id }) => ({ checkId: id, documentIds: [colony.id] })),
    );
  });

  test("mixed scopes name all Documents while each sentence keeps the scope it searched", async () => {
    const { core, client, clock, add, mindId, folderId } = await setUp();
    await core.checkMind(request(mindId, "all"));
    await core.checkSentences({
      requestId: "widen-puffins",
      mindId,
      action: "check-against-documents",
      from: { blockId: "two", offset: 0 },
      to: { blockId: "two", offset: PUFFINS.length },
      allDocuments: true,
    });
    clock.advance(60_000);
    const added = await add("Seabirds.md", `# Seabirds\n\n${PENGUINS}\n`);
    await core.moveToFolder({ documentIds: [added.id], folderId });
    expect(await core.planMindCheck(mindId, "added")).toMatchObject({
      kind: "ready",
      sentences: 2,
      inFolder: false,
    });
    clock.advance(60_000);
    await core.checkMind(request(mindId, "added"));
    const checks = await checksIn(client);
    expect(checks.find((each) => each.sentence === PENGUINS)?.widened).toBe(false);
    expect(checks.find((each) => each.sentence === PUFFINS)?.widened).toBe(true);
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);
  });

  test("Undo restores when a Document joined its Folder, even after moving it twice", async () => {
    const { core, clock, mindId, folderId } = await setUp();
    const before = (await core.getLibrary()).assignments.find((each) => each.groupId === folderId);
    if (!before) throw new Error("No filed Document.");
    clock.advance(60_000);
    await core.checkMind(request(mindId, "all"));
    for (const time of [1, 2]) {
      clock.advance(60_000);
      const move = await core.moveToFolder({ documentIds: [before.documentId], folderId: null });
      const moved = move.documents[0];
      if (!moved) throw new Error(`Move ${time} returned no Document.`);
      clock.advance(60_000);
      await core.restoreAssignment(moved.id, moved.change.before, moved.change.after);
      const restored = (await core.getLibrary()).assignments.find(
        (each) => each.documentId === moved.id,
      );
      if (!restored) throw new Error("No assignment.");
      expect(restored).toEqual(before);
      expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);
      expect(await core.planMindCheck(mindId, "added")).toEqual({ kind: "nothing" });
    }
    clock.advance(60_000);
    await core.deleteLibraryGroup(folderId);
    clock.advance(60_000);
    await core.restore([{ kind: "folder", id: folderId }]);
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);
    expect(await core.planMindCheck(mindId, "added")).toEqual({ kind: "nothing" });
    const { documentId: goneId, ...fields } = before;
    await expect(
      core.restoreAssignment(
        goneId,
        { assignment: { ...fields, filedAt: "yesterday" } },
        { assignment: null },
      ),
    ).rejects.toThrow();
  });

  test("filings from before migration 98 use their creation time, including when Undo restores them", async () => {
    const { core, clock, add, dataDir, mindId, folderId } = await setUp();
    clock.advance(60_000);
    await core.checkMind(request(mindId, "all"));
    clock.advance(60_000);
    const added = await add("Seabirds.md", `# Seabirds\n\n${PENGUINS}\n`);
    await core.moveToFolder({ documentIds: [added.id], folderId });
    const expected = await core.documentsAddedSinceChecks(mindId);
    expect(expected).toHaveLength(2);
    core.close();

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.exec("ALTER TABLE document_groups DROP COLUMN filed_at");
      db.run("DELETE FROM schema_migrations WHERE version = ?", [98]);
    } finally {
      db.close();
    }
    const reopened = startCore(dataDir, { now: clock.now });
    expect(await reopened.documentsAddedSinceChecks(mindId)).toEqual(expected);
    const before = (await reopened.getLibrary()).assignments.find(
      (each) => each.documentId === added.id,
    );
    if (!before) throw new Error("No assignment.");
    clock.advance(60_000);
    const move = await reopened.moveToFolder({ documentIds: [added.id], folderId: null });
    const moved = move.documents[0];
    if (!moved) throw new Error("Move returned no Document.");
    clock.advance(60_000);
    await reopened.restoreAssignment(moved.id, moved.change.before, moved.change.after);
    const restored = (await reopened.getLibrary()).assignments.find(
      (each) => each.documentId === added.id,
    );
    if (!restored) throw new Error("No assignment.");
    expect(restored).toEqual(before);
    expect(await reopened.documentsAddedSinceChecks(mindId)).toEqual(expected);
  });

  // protects=the window asks for the Documents added since a Note's checks again as marks land and Documents are read, and the main process answers it: it reads no Passage, since reading every Passage of a large Library held the window for seconds each time; fails_when=a statement it runs scans the passages table
  test("counts the Documents added since without reading every Passage", async () => {
    const { core, clock, add, dataDir, mindId, folderId } = await setUp();
    clock.advance(60_000);
    await core.checkMind(request(mindId, "all"));
    clock.advance(60_000);
    const added = await add("Seabirds.md", `# Seabirds\n\n${PENGUINS}\n`);
    await core.moveToFolder({ documentIds: [added.id], folderId });
    const ran = await statementsUntilAnswered(async () => {
      expect(await core.documentsAddedSinceChecks(mindId)).toHaveLength(2);
    });
    core.close();

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const scans = [...new Set(ran)]
        .filter((sql) => !/\btemp\./i.test(sql))
        .filter((sql) =>
          db
            .all<{ detail: string }>(
              `EXPLAIN QUERY PLAN ${sql}`,
              Array.from(sql.matchAll(/\?/g), () => null),
            )
            .some((step) => /^SCAN passages\b/.test(step.detail)),
        );
      expect(scans).toEqual([]);
    } finally {
      db.close();
    }
  });

  // protects=typing in a checked Note asks for the Documents added since after each change: unless a Document changed too, no text is read or compared again, since that held the window for half a minute with 100 of them; fails_when=an edit to the Note reads the Documents' texts again
  test("an edit to the Note alone reads no Document's text again", async () => {
    const { core, client, clock, add, dataDir, mindId, folderId } = await setUp(`\n${QUAY}\n`);
    await core.checkMind(request(mindId, "all"));
    clock.advance(60_000);
    const newer = await add("Tides 2027.md", `# Tides\n\n${MOON}\n\n${QUAY}\n`);
    await core.moveToFolder({ documentIds: [newer.id], folderId });
    await client.settled();
    core.close();

    const reopened = startCore(dataDir, { now: clock.now });
    const editor = await connectToMind(reopened, mindId);
    const textsRead = async () => {
      const ran = await statementsUntilAnswered(async () => {
        const since = await reopened.documentsAddedSinceChecks(mindId);
        expect(since.map(({ documentIds }) => documentIds)).toContainEqual([newer.id]);
      });
      return ran.filter((sql) => /\bdocument_pages\b/.test(sql)).length;
    };
    expect(await textsRead()).toBeGreaterThan(0);

    appendParagraph(editor, WEEKLY);
    await editor.settled();
    expect(await textsRead()).toBe(0);
  });

  test("resolves scope once per widened flag regardless of how many unsupported checks the Note holds", async () => {
    const counts: number[] = [];
    for (const sentenceCount of [2, 12]) {
      const { core, client, clock, plans, add, mindId, folderId } = await setUp();
      const lines = Array.from(
        { length: sentenceCount },
        (_, index) => `Unverified harbour claim number ${index + 1} has no source.`,
      );
      for (const line of lines) plans[line] = { verdict: "unsupported" };
      writeMind(
        client,
        lines.map((line, index) => ({
          type: "paragraph" as const,
          attrs: { id: `u-${index}` },
          content: [text(line)],
        })),
      );
      await client.settled();
      clock.advance(60_000);
      await core.checkMind(request(mindId, "all"));
      clock.advance(60_000);
      const added = await add(`Added-${sentenceCount}.md`, "# Added\n\nExtra text.\n");
      await core.moveToFolder({ documentIds: [added.id], folderId });

      const getSpy = vi.spyOn(StatementSync.prototype, "get");
      const allSpy = vi.spyOn(StatementSync.prototype, "all");
      try {
        const result = await core.documentsAddedSinceChecks(mindId);
        expect(result).toHaveLength(sentenceCount);
        counts.push(getSpy.mock.calls.length + allSpy.mock.calls.length);
      } finally {
        getSpy.mockRestore();
        allSpy.mockRestore();
      }
      core.close();
    }
    const [two = 0, twelve = 0] = counts;
    expect(two).toBeGreaterThan(0);
    expect(twelve).toBe(two);
  });
});
