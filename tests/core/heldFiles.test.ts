/**
 * A file saved again that nobody may read, as Word or a virus scanner leaves one on Windows: a check
 * reads the files saved again first, waits a little for one that is held, and says so when it stays
 * held. Nothing is judged on the text of before without a word.
 */
import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, test, vi } from "vitest";

const held = vi.hoisted(() => new Set<string>());
vi.mock("node:fs", async (original) =>
  (await import("../helpers/heldFiles")).fsHolding(held, original),
);
vi.mock("node:fs/promises", async (original) =>
  (await import("../helpers/heldFiles")).fsPromisesHolding(held, original),
);
vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { ALL_SHARED_ID, type Core, type Document } from "../../src/core";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { unreadAskKey } from "../../src/shared/unreadFiles";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, checkingCore } from "../helpers/checkedFiles";
import { watchFoldersForReal } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { docxOf } from "../helpers/office";

const NAMES = {
  en: {
    report: "Harbour report.md",
    line: "The harbour has two berths.",
    now: "The harbour has five berths.",
    facts: "A survey of the coast says the harbour has two berths for ferries.",
    factsNow: "A survey of the coast says the harbour has five berths for ferries now.",
  },
  zh: {
    report: "港口报告.md",
    line: "港口共有两个泊位。",
    now: "港口共有五个泊位。",
    facts: "海岸调查显示，港口共有两个泊位供渡轮停靠。",
    factsNow: "海岸调查显示，港口现在共有五个泊位供渡轮停靠。",
  },
};

watchFoldersForReal();

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const reportOf = async (core: Core, documentId: string, folderId: string | null) => {
  const doc = await core.readCheckDoc({ kind: "file", documentId });
  if (!doc) throw new Error("No check.");
  return evaluateFileCheck(doc, {
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId,
  }).evaluation;
};

const now = async (core: Core, { id }: Document) => {
  const document = (await core.listDocuments()).find((each) => each.id === id);
  if (!document) throw new Error("It is gone.");
  return document;
};

async function reportOnFacts(words: (typeof NAMES)["en"]) {
  const given = await checkedFilesCore(`${words.facts}\n`, () => "supported");
  const path = await writeSourceFile(given.files, words.report, `${words.line}\n`);
  const { document } = await given.checked(path);
  const source = (await given.core.listDocuments()).find(({ name }) => name === "Harbour facts");
  if (!source) throw new Error("No source.");
  return { ...given, document, path, source };
}

describe.each(Object.entries(NAMES))("%s", (_language, words) => {
  // protects=a source saved again and held is among the files the check couldn't read, so its card doesn't say all is supported, and it is read by itself once let go; fails_when=the check says nothing of it, or its old text stays after the hold ends; no_claim=how long real programs hold a file.
  test("a source saved again and held is said by the check, and read by itself once it is let go", async () => {
    const { core, coast, document, press, source } = await reportOnFacts(words);
    const askKey = async () => unreadAskKey(await core.listDocuments(), [], null);
    const before = await askKey();
    expect((await reportOf(core, document.id, coast.id)).state?.kind).toBe("checked");

    held.add(source.path);
    await writeFile(source.path, `${words.factsNow}\n`);
    // The app learns of the save from its watcher, so a check pressed at once may still miss it.
    const { state, unread } = await vi.waitFor(async () => {
      await press({ kind: "file", documentId: document.id }, true);
      const report = await reportOf(core, document.id, coast.id);
      expect(report.unread).toHaveLength(1);
      return report;
    });
    expect(unread[0]).toMatchObject({ name: "Harbour facts.md", reason: "changed-held" });
    expect(state?.kind).toBe("needs-look");
    await vi.waitFor(async () => expect((await now(core, source)).fileBlocked).toBe("held"));
    // All asks for its list again as the key changes: when the file is held, and when it is read.
    expect(await askKey()).not.toBe(before);
    expect(await core.listUnreadFiles(null)).toHaveLength(1);

    held.delete(source.path);
    await vi.waitFor(async () => {
      const read = await now(core, source);
      expect(read).toMatchObject({ fileStatus: "available", status: "ready" });
      expect(read.contentHash).not.toBe(source.contentHash);
    });
    expect(await askKey()).toBe(before);
    expect(await core.listUnreadFiles(null)).toEqual([]);
    await press({ kind: "file", documentId: document.id }, true);
    expect((await reportOf(core, document.id, coast.id)).unread).toEqual([]);
  });

  // protects=a check of a file saved again reads it first, tries a held one for a few seconds, and then says why with nothing sent; fails_when=the text of before is checked, or a sentence is sent; no_claim=the card's look.
  test("a file saved again and held isn't checked on its old text, and is once it is let go", async () => {
    const { core, asked, document, path, press } = await reportOnFacts(words);
    const sent = asked.sentences.length;
    held.add(path);
    await writeFile(path, `${words.now}\n`);
    expect(await core.checkItem({ item: { kind: "file", documentId: document.id } })).toEqual({
      kind: "refused",
      made: { ok: false, reason: "saved-again", name: document.name, why: "held" },
    });
    expect(asked.sentences).toHaveLength(sent);

    setTimeout(() => held.delete(path), 1_000);
    await press({ kind: "file", documentId: document.id });
    expect(asked.sentences.slice(sent)).toEqual([words.now]);
  });
});

// protects=one sentence of a held file saved again isn't checked on its old text either, and a hold alone, with nothing saved, stops no check; fails_when=the sentence's check runs, or an unchanged held file is refused; no_claim=a sentence of an older version opened on purpose.
test("a sentence of a held file: refused in words once the file was saved again, checked while it wasn't", async () => {
  const { core, asked, document, path, press } = await reportOnFacts(NAMES.en);
  held.add(path);
  const sent = asked.sentences.length;
  const start = await core.checkItem({
    item: { kind: "file", documentId: document.id },
    again: true,
  });
  expect(start.kind).toBe("own-ai");
  await expect.poll(() => asked.sentences.length).toBeGreaterThan(sent);

  await writeFile(path, `${NAMES.en.now}\n`);
  const targetId = start.kind === "own-ai" ? start.targetId : "";
  const sentence = core.checkSentences({
    requestId: "one",
    mindId: targetId,
    from: { blockId: "any", offset: 0 },
    to: { blockId: "any", offset: 5 },
    action: "check-against-documents",
  });
  await expect(sentence).rejects.toMatchObject({
    wording: { key: "error.check.savedAgain.held", values: { name: document.name } },
  });
  held.delete(path);
  await press({ kind: "file", documentId: document.id });
});

// protects=a held file is said to be in use, not missing, when it is opened or exported; fails_when=either says the file is missing; no_claim=Word itself.
test("opening or exporting a held file says another app is using it", async () => {
  const { core, checked, files } = await checkedFilesCore(`${NAMES.en.facts}\n`, () => "supported");
  const path = await writeSourceFile(
    files,
    "Harbour report.docx",
    docxOf([{ text: NAMES.en.line }]),
  );
  const { document, check } = await checked(path);
  held.add(path);
  const said = {
    wording: { key: "error.document.fileHeld", values: { name: document.name } },
  };
  await expect(core.openDocumentInApp(document.id)).rejects.toMatchObject(said);
  expect(await now(core, document)).toMatchObject({ fileBlocked: "held" });
  await expect(core.exportMind(check.targetId, { format: "docx" })).rejects.toMatchObject(said);
  held.delete(path);
  await expect(core.openDocumentInApp(document.id)).rejects.toThrow("can't open files");
  expect((await now(core, document)).fileStatus).toBe("available");
});

// protects=a source saved while the app was closed and held as it starts is said by the next check, and read by itself once let go; fails_when=its old text is judged without a word after a start; no_claim=a file whose program keeps the time of its last save.
test("a source saved while the app was closed, still held as it starts, is said by the check", async () => {
  const words = NAMES.en;
  const before = await reportOnFacts(words);
  const { document, source, coast } = before;
  await before.core.close();
  await writeFile(source.path, `${words.factsNow}\n`);
  held.add(source.path);

  const { core, press } = await checkingCore(() => "supported", before.dataDir);
  await press({ kind: "file", documentId: document.id }, true);
  const { unread } = await reportOf(core, document.id, coast.id);
  expect(unread.map(({ name, reason }) => ({ name, reason }))).toEqual([
    { name: "Harbour facts.md", reason: "changed-held" },
  ]);

  held.delete(source.path);
  await vi.waitFor(async () =>
    expect((await now(core, source)).contentHash).not.toBe(source.contentHash),
  );
});

// protects=in a check of all Documents, a result resting on a source saved again and held keeps the button amber, while a held source no result rests on is only named; fails_when=the button is green on a result from older text; no_claim=the button's look.
test("checked against all Documents, a held source counts where a result rests on it", async () => {
  const { core, press } = await checkingCore(() => "supported");
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: false,
  });
  const files = await createSourceFolder();
  const [source, other, document] = await addAndProcess(core, [
    await writeSourceFile(files, "Harbour facts.md", `${NAMES.en.facts}\n`),
    await writeSourceFile(files, "Lighthouse.md", "The lighthouse was painted white.\n"),
    await writeSourceFile(files, NAMES.en.report, `${NAMES.en.line}\n`),
  ]);
  if (!source || !other || !document) throw new Error("Not all were added.");
  await press({ kind: "file", documentId: document.id });

  const checkedWhileHeld = async ({ path }: Document) => {
    held.add(path);
    await writeFile(path, `${NAMES.en.factsNow} ${path.length}\n`);
    return vi.waitFor(async () => {
      await press({ kind: "file", documentId: document.id }, true);
      const { state, unread } = await reportOf(core, document.id, null);
      expect(unread.map(({ reason }) => reason)).toEqual(["changed-held"]);
      return state;
    });
  };
  expect(await checkedWhileHeld(other)).toMatchObject({ kind: "checked", unread: 1 });
  held.delete(other.path);
  await vi.waitFor(async () =>
    expect((await now(core, other)).contentHash).not.toBe(other.contentHash),
  );
  expect(await checkedWhileHeld(source)).toMatchObject({ kind: "needs-look", unread: 1 });
  held.delete(source.path);
});

// protects=a check of one Folder starts at once while a file outside it is saved again and held, and still waits for one inside it; fails_when=every check waits for any file of the Library; no_claim=how fast a check is on a slow computer.
test("a check of one Folder waits for a file saved again in it, and for no other", async () => {
  const words = NAMES.en;
  const { core, asked, document, files, source } = await reportOnFacts(words);
  const [outside] = await addAndProcess(core, [
    await writeSourceFile(files, "Lighthouse.md", "The lighthouse was painted white.\n"),
  ]);
  if (!outside) throw new Error("It wasn't added.");
  const startsAfterMs = async () => {
    const sent = asked.sentences.length;
    const from = Date.now();
    await core.checkItem({ item: { kind: "file", documentId: document.id }, again: true });
    await expect.poll(() => asked.sentences.length, { timeout: 30_000 }).toBeGreaterThan(sent);
    return Date.now() - from;
  };
  const savedAndHeld = async ({ path }: Document) => {
    held.add(path);
    await writeFile(path, `${words.factsNow}\n`);
  };
  // A check waits five seconds for a held file.
  await savedAndHeld(outside);
  await vi.waitFor(async () => expect((await now(core, outside)).fileBlocked).toBe("held"));
  expect(await startsAfterMs()).toBeLessThan(5_000);
  await savedAndHeld(source);
  await vi.waitFor(async () => expect((await now(core, source)).fileBlocked).toBe("held"));
  expect(await startsAfterMs()).toBeGreaterThanOrEqual(5_000);
  held.clear();
});
