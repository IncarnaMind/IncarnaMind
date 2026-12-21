/**
 * A Word file imported as a Mind is also added as a Document (#720): the
 * file as received, which Answers cite, while the Mind is the User's working
 * copy. Its own checks never use it as evidence; a newer draft becomes a new
 * version of it; exporting the Mind and deleting either leave the other.
 */
import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE, type Document, type ImportWordFileInput } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { wordFileOf } from "../../src/shared/wordFiles";
import { checkingModel } from "../helpers/checks";
import { shownPassages, unaskedModel } from "../helpers/citations";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, sha256, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { refuseWrites } from "../helpers/failingStorage";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { type ModelCall, scriptedModels } from "../helpers/models";
import { paragraph, wordFile } from "../helpers/word";
import { importWordMind } from "../helpers/wordMinds";

const CAP =
  "Each party's total liability is capped at the fees paid in the twelve months before the claim.";
const PAYMENT = "The Buyer pays each invoice within 30 days of receiving it.";

/** A supply agreement of two clauses; `cap` is clause 9's sentence. */
const contract = (cap = CAP) =>
  wordFile({
    body: [
      paragraph("Supply agreement", { style: "Title" }),
      paragraph("Clause 8 Payment", { style: "Heading1" }),
      paragraph(PAYMENT),
      paragraph("Clause 9 Limitation of liability", { style: "Heading1" }),
      paragraph(cap),
    ].join(""),
  });

async function setUp(model: MockLanguageModelV4 = unaskedModel()) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const core = startCore(dataDir, { createChatModel: scriptedModels(model).createChatModel });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  return { core, dataDir, sources };
}

async function saveContract(folder: string, bytes: Buffer = contract()): Promise<string> {
  await mkdir(folder, { recursive: true });
  const path = join(folder, "Supply agreement.docx");
  await writeFile(path, bytes);
  return path;
}

/** Imports the file with its original, and waits until the original's Document is read. */
async function importWithOriginal(
  core: Core,
  path: string,
  input: Partial<ImportWordFileInput> = {},
): Promise<{ mindId: string; client: MindClient; document: Document }> {
  const imported = await importWordMind(core, { path, origin: "own", addOriginal: true, ...input });
  const documentId = wordFileOf(imported.client.doc)?.documentId;
  if (!documentId) throw new Error("The original wasn't added.");
  const [document] = await waitForProcessing(core, [documentId]);
  return { ...imported, document: document as Document };
}

/** The Mind's paragraph that holds `text`, selected whole. */
function selected(client: MindClient, text: string) {
  let found: { blockId: string; length: number } | null = null;
  readMind(client).descendants((node) => {
    if (found || node.type.name !== "paragraph" || !node.textContent.includes(text)) return;
    found = { blockId: node.attrs.id as string, length: node.textContent.length };
  });
  if (!found) throw new Error(`No paragraph holds "${text}".`);
  const { blockId, length } = found;
  return { from: { blockId, offset: 0 }, to: { blockId, offset: length } };
}

describe("the original as a Document", () => {
  test("is added in the Mind's Folder, and the Mind and the Document each know the other", async () => {
    const { core, sources } = await setUp();
    const legal = await core.createLibraryGroup({ name: "Legal", description: "" });
    const path = await saveContract(sources);

    const { mindId, client, document } = await importWithOriginal(core, path, {
      folderId: legal.id,
    });

    expect((await core.listMinds()).find((mind) => mind.id === mindId)?.folderId).toBe(legal.id);
    expect(document).toMatchObject({
      kind: "docx",
      path: await realpath(path),
      contentHash: sha256(await readFile(path)),
      linkedFolderId: null,
      status: "ready",
      importedAs: mindId,
      ownFile: null,
    });
    const { assignments } = await core.getLibrary();
    expect(assignments.find((each) => each.documentId === document.id)).toMatchObject({
      groupId: legal.id,
      source: "user",
    });
    expect(wordFileOf(client.doc)?.documentId).toBe(document.id);
  });

  test("imported twice, the file is one Document, which both Minds name", async () => {
    const { core, sources } = await setUp();
    const path = await saveContract(sources);

    const first = await importWithOriginal(core, path);
    const second = await importWithOriginal(core, path);

    expect(second.document.id).toBe(first.document.id);
    expect((await core.listDocuments()).map((each) => [each.id, each.importedAs])).toEqual([
      [first.document.id, second.mindId],
    ]);
    expect(wordFileOf(first.client.doc)?.documentId).toBe(first.document.id);
  });

  test("that the Library can't take is said, and adding it again links it", {
    skip: process.platform === "win32" || process.getuid?.() === 0,
  }, async () => {
    const errors: { event: string; fields: unknown }[] = [];
    const log = {
      info: () => undefined,
      warn: () => undefined,
      error: (event: string, fields?: unknown) => errors.push({ event, fields }),
    };
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { log });
    const path = await saveContract(await createTempDataFolder());
    expect((await core.checkWordFile(path)).refusal).toBeNull();
    // Read when checked, then not readable: the import goes on from what it read.
    await chmod(path, 0o000);
    const result = await core.importWordFile({ path, origin: "own", addOriginal: true });
    await chmod(path, 0o644);

    expect(result).toMatchObject({ ok: true, originalAdded: false });
    if (!result.ok) throw new Error("Refused.");
    expect(await core.listDocuments()).toEqual([]);
    expect(errors).toContainEqual({
      event: "word.import.originalNotAdded",
      fields: expect.objectContaining({
        mindId: result.mind.id,
        error: expect.stringMatching(/\S/),
      }),
    });
    expect(JSON.stringify(errors)).not.toContain("Supply agreement");

    expect(await core.addWordOriginal(result.mind.id, path)).toBe(true);
    const client = await connectToMind(core, result.mind.id);
    const [document] = await core.listDocuments();
    expect(document?.importedAs).toBe(result.mind.id);
    expect(wordFileOf(client.doc)?.documentId).toBe(document?.id);
  });

  // protects=when the Library can't take the original and the Note can't be made either, the import fails and the Library's failure is still logged, without a Note to name or the file's name; fails_when=only the import's own failure is left, the Library's never logged; no_claim=what the User is told of the failed import.
  test("that the Library can't take is said when the Note can't be made either", {
    skip: process.platform === "win32" || process.getuid?.() === 0,
  }, async () => {
    const errors: { event: string; fields: unknown }[] = [];
    const log = {
      info: () => undefined,
      warn: () => undefined,
      error: (event: string, fields?: unknown) => errors.push({ event, fields }),
    };
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { log });
    const path = await saveContract(await createTempDataFolder());
    expect((await core.checkWordFile(path)).refusal).toBeNull();
    await chmod(path, 0o000);
    const restore = refuseWrites(dataDir, { tables: ["word_packages"] });
    await expect(core.importWordFile({ path, origin: "own", addOriginal: true })).rejects.toThrow();
    restore();
    await chmod(path, 0o644);

    const notAdded = errors.filter((each) => each.event === "word.import.originalNotAdded");
    expect(notAdded).toEqual([
      {
        event: "word.import.originalNotAdded",
        fields: { error: expect.stringMatching(/\S/), message: expect.any(String) },
      },
    ]);
    expect(JSON.stringify(notAdded)).not.toContain("Supply agreement");
    expect(await core.listMinds()).toEqual([]);
  });

  test("left unticked, the Mind is imported alone", async () => {
    const { core, sources } = await setUp();
    const path = await saveContract(sources);

    const result = await core.importWordFile({ path, origin: "own" });
    expect(result).not.toHaveProperty("originalAdded");
    if (!result.ok) throw new Error("Refused.");
    const client = await connectToMind(core, result.mind.id);

    expect(await core.listDocuments()).toEqual([]);
    expect(wordFileOf(client.doc)?.documentId).toBeNull();
  });
});

describe("the Mind's own checks", () => {
  test("never use its original as evidence, though Answers may", async () => {
    const calls: ModelCall[] = [];
    const model = checkingModel({ [CAP]: { verdict: "supported", quote: CAP } }, calls);
    const { core, sources } = await setUp(model);
    const { mindId, client, document } = await importWithOriginal(
      core,
      await saveContract(join(sources, "Received")),
    );
    const memo = await writeSourceFile(
      sources,
      "Negotiation notes.md",
      "We asked for the liability cap to be the fees paid in the last twelve months.",
    );
    await addAndProcess(core, [memo]);
    expect(
      (await core.searchPassages("liability capped twelve months", { mode: "keyword" })).map(
        (passage) => passage.documentId,
      ),
    ).toContain(document.id);

    for (const action of ["check-against-documents", "find-support"] as const) {
      const result = await core.checkSentences({
        requestId: crypto.randomUUID(),
        mindId,
        action,
        ...selected(client, CAP),
      });
      expect(result).toMatchObject({ kind: "checked", sentences: 1 });
    }

    const searched = calls.flatMap((call) =>
      call.results
        .filter((result) => result.tool === "search_documents")
        .flatMap((result) => shownPassages(result.text)),
    );
    expect(searched.length).toBeGreaterThan(0);
    expect(searched.map((passage) => passage.document)).not.toContain(document.name);
    readMind(client).descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name !== "claimCheck") continue;
        expect(mark.attrs.evidence?.documentId ?? null).not.toBe(document.id);
      }
    });
  });

  test("with only its original to search, have nothing to check against", async () => {
    const { core, sources } = await setUp(checkingModel({}));
    const { mindId, client } = await importWithOriginal(core, await saveContract(sources));

    const result = await core.checkSentences({
      requestId: crypto.randomUUID(),
      mindId,
      action: "check-against-documents",
      ...selected(client, CAP),
    });

    expect(result).toEqual({ kind: "no-documents", folderId: null });
  });
});

describe("a newer draft", () => {
  test("the same file again is no newer draft", async () => {
    const { core, sources } = await setUp();
    await importWithOriginal(core, await saveContract(join(sources, "v1")));
    const copy = await saveContract(join(sources, "copy"));

    expect((await core.checkWordFile(copy, null)).earlierDraft).toBeNull();
  });
});

describe("the Document stays as it was", () => {
  test("when the Mind is exported, edited or not", async () => {
    const { core, sources, dataDir } = await setUp();
    const path = await saveContract(sources);
    const bytes = await readFile(path);
    const { mindId, document } = await importWithOriginal(core, path);
    const passagesOf = () =>
      queryDatabase<{ text: string }>(
        dataDir,
        "SELECT text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
        [document.id],
      );
    const passages = passagesOf();

    await core.exportMind(mindId, { format: "docx" });
    await core.exportMind(mindId, { format: "markdown" });

    const [after] = await core.listDocuments();
    expect(after).toMatchObject({
      id: document.id,
      contentHash: document.contentHash,
      ownFile: null,
      status: "ready",
    });
    expect(await readFile(path)).toEqual(bytes);
    expect(passagesOf()).toEqual(passages);
  });
});

describe("deleting one", () => {
  test("leaves the other", async () => {
    const { core, sources } = await setUp();
    const first = await importWithOriginal(core, await saveContract(join(sources, "v1")));

    await core.deleteMind(first.mindId);
    const [kept] = await core.listDocuments();
    expect(kept).toMatchObject({ id: first.document.id, importedAs: null, status: "ready" });

    const second = await importWithOriginal(core, await saveContract(join(sources, "v2")));
    await core.deleteDocument(second.document.id);
    expect((await core.listMinds()).map((mind) => mind.id)).toContain(second.mindId);
    expect(wordFileOf(second.client.doc)?.documentId).toBe(second.document.id);
  });
});

describe("copy lineage across Folders (#1037)", () => {
  // protects=copies of an imported Note made before the upgrade, and copies of those, get the Note's original Document when it is added after the upgrade, and a separate import of the same file in another Folder doesn't; fails_when=migration 202 leaves older copies without their lineage, or finds it by content hash.
  test("copies made before the upgrade still take the original added after it", async () => {
    const { core, dataDir, sources } = await setUp();
    const other = await core.createLibraryGroup({ name: "Client Y", description: "" });
    const path = await saveContract(join(sources, "a"));
    const note = await importWordMind(core, { path, origin: "own" });
    const separate = await importWordMind(core, { path, origin: "own", folderId: other.id });
    const copy = await core.duplicateMind(note.mindId);
    const copyOfCopy = await core.duplicateMind(copy.id);
    await core.close();

    const before = openDatabase(join(dataDir, DATABASE_FILE));
    before.exec(`
      DROP INDEX word_packages_by_copied_from;
      ALTER TABLE word_packages DROP COLUMN copied_from_package_id;
      DELETE FROM schema_migrations WHERE version = 202;
    `);
    before.close();

    const upgraded = startCore(dataDir);
    expect(await upgraded.addWordOriginal(note.mindId, path)).toBe(true);
    const [original] = await upgraded.listDocuments();
    const linked = Object.fromEntries(
      queryDatabase<{ mind_id: string; source_document_id: string | null }>(
        dataDir,
        "SELECT mind_id, source_document_id FROM word_packages",
      ).map((row) => [row.mind_id, row.source_document_id]),
    );
    expect(linked).toEqual({
      [note.mindId]: original?.id,
      [copy.id]: original?.id,
      [copyOfCopy.id]: original?.id,
      [separate.mindId]: null,
    });
  });

  // protects=importing the same .docx into two Folders and giving one its original Document links only that Note and its copies (even copies made before addWordOriginal), so the other Folder's Note still searches that Document and its newer versions (EN and ZH titles); fails_when=linkSourceDocument matches by sha256 across Folders and cross-links the unrelated Note.
  test.each([
    {
      lang: "en",
      folderA: "Client X",
      folderB: "Client Y",
      fileName: "Master Services Template.docx",
      v2Name: "Master Services Template v2.docx",
      claim: "The deposit is held in escrow for 45 days after completion.",
      v2Fact:
        "Under the revised schedule, the deposit is held in escrow for 45 days after completion.",
    },
    {
      lang: "zh",
      folderA: "甲公司项目",
      folderB: "乙公司项目",
      fileName: "技术服务模板合同.docx",
      v2Name: "技术服务模板合同修订版.docx",
      claim: "质保金在竣工验收后四十五日内退还。",
      v2Fact: "修订条款明确约定，质保金在竣工验收后四十五日内退还。",
    },
  ])(
    "giving one Folder's Note its original links only that Note and its copies, leaving the other Folder's Note checking that Document (%s)",
    async ({ folderA, folderB, fileName, v2Name, claim, v2Fact }) => {
      const calls: ModelCall[] = [];
      const model = checkingModel({ [claim]: { verdict: "supported", quote: v2Fact } }, calls);
      const { core, dataDir, sources } = await setUp(model);
      const groupA = await core.createLibraryGroup({ name: folderA, description: "" });
      const groupB = await core.createLibraryGroup({ name: folderB, description: "" });

      const templateBytes = wordFile({
        body: [
          paragraph("Agreement", { style: "Heading1" }),
          paragraph(PAYMENT),
          paragraph(claim),
        ].join(""),
      });
      const dirA = join(sources, "a");
      const dirB = join(sources, "b");
      await mkdir(dirA, { recursive: true });
      await mkdir(dirB, { recursive: true });
      const pathA = join(dirA, fileName);
      const pathB = join(dirB, fileName);
      await writeFile(pathA, templateBytes);
      await writeFile(pathB, templateBytes);

      const noteA = await importWordMind(core, {
        path: pathA,
        origin: "own",
        folderId: groupA.id,
      });
      const noteB = await importWordMind(core, {
        path: pathB,
        origin: "own",
        folderId: groupB.id,
      });
      // Duplicate Note B (and duplicate the copy) BEFORE adding Note B's original Document.
      const copyB1 = await core.duplicateMind(noteB.mindId);
      const copyB2 = await core.duplicateMind(copyB1.id);

      expect(await core.addWordOriginal(noteB.mindId, pathB)).toBe(true);
      const [docB] = await core.listDocuments();
      if (!docB) throw new Error("Original Document was not added.");
      await waitForProcessing(core, [docB.id]);

      const sourceOf = (mindId: string) =>
        queryDatabase<{ source_document_id: string | null }>(
          dataDir,
          "SELECT source_document_id FROM word_packages WHERE mind_id = ? AND deleted_at IS NULL",
          [mindId],
        )[0]?.source_document_id ?? null;

      expect(sourceOf(noteB.mindId)).toBe(docB.id);
      expect(sourceOf(copyB1.id)).toBe(docB.id);
      expect(sourceOf(copyB2.id)).toBe(docB.id);
      expect(sourceOf(noteA.mindId)).toBeNull();

      // Update docB to a newer version holding the evidence fact and assign it to Folder A too
      // so both Notes' default checks can reach it if not excluded as their own source.
      const v2Path = join(dirB, v2Name);
      await writeFile(v2Path, wordFile({ body: paragraph(v2Fact) }));
      await importWordMind(core, {
        path: v2Path,
        origin: "own",
        folderId: groupB.id,
        addOriginal: true,
        newVersionOf: docB.id,
      });
      await waitForProcessing(core, [docB.id]);
      const updatedDocB = (await core.listDocuments()).find((each) => each.id === docB.id);
      if (!updatedDocB) throw new Error("Updated Document missing.");

      // Check Note A across all Documents: Note A MUST search docB and find its passages.
      const beforeA = calls.length;
      const resultA = await core.checkSentences({
        requestId: crypto.randomUUID(),
        mindId: noteA.mindId,
        action: "check-against-documents",
        allDocuments: true,
        ...selected(noteA.client, claim),
      });
      expect(resultA).toMatchObject({ kind: "checked", sentences: 1 });
      const shownToA = calls
        .slice(beforeA)
        .flatMap((call) =>
          call.results
            .filter((r) => r.tool === "search_documents")
            .flatMap((r) => shownPassages(r.text).map((p) => p.document)),
        );
      expect(shownToA).toContain(updatedDocB.name);

      // Check Note B's copy (duplicated before addWordOriginal): docB and its v2 MUST stay excluded.
      const copyB2Client = await connectToMind(core, copyB2.id);
      const resultB2 = await core.checkSentences({
        requestId: crypto.randomUUID(),
        mindId: copyB2.id,
        action: "check-against-documents",
        allDocuments: true,
        ...selected(copyB2Client, claim),
      });
      expect(resultB2).toMatchObject({ kind: "no-documents" });
    },
  );
});
