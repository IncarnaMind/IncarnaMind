/**
 * Checks kept in a Note before #4170 (earlier check Notes): `readCheckDoc` and `checkStates` read
 * them through `earlierCheckNotes.ts`; re-checking through `checkItem` or `checkMind` emits
 * `noteCheck.running`, supports Stop, and never uses `verification.documentId` as evidence; and
 * exporting to Word with `checkComments: true` writes comments on what needs a look in English and
 * Chinese even while the Note's own `verification.comments` flag is false.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE, MIND_SETTINGS_FIELD, type NoteCheckRunningEvent } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { writeVerification } from "../../src/shared/verification";
import { checkGenerate, checkReply, isCheckRun, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { appResult } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import {
  CONTRADICTED,
  DIFFERS,
  NOT_FOUND,
  SUPPORTED,
  setUpWordVerify,
  THEIRS_ADDED,
} from "../helpers/verifiedWord";

const SOURCE_TIDES = [
  "# Tides",
  "",
  "Spring tides happen at new moon and at full moon, when the Sun and the Moon pull together.",
  "",
  "Harbours publish the times of high water every year.",
].join("\n");

const PDF_SUPPORTED = "Spring tides come at new and full moon.";
const PDF_CONTRADICTED = "Harbours publish the times of high water every week.";

const PDF_PLANS: Record<string, Plan> = {
  [PDF_SUPPORTED]: {
    verdict: "supported",
    quote: "Spring tides happen at new moon and at full moon",
    says: "Tides says spring tides happen at new and full moon.",
  },
  [PDF_CONTRADICTED]: {
    verdict: "contradicted",
    quote: "Harbours publish the times of high water every year.",
    says: "Tides says harbours publish them every year, not every week.",
  },
};

const PDF_BYTES = buildPdf([{ lines: ["Harbour report", PDF_SUPPORTED, PDF_CONTRADICTED] }]);

/** Records an earlier check Note in `agent_files` + `agent_file_versions`, as existed before #4170. */
function linkEarlierCheckNote(
  dataDir: string,
  input: {
    fileId: string;
    versionId: string;
    documentId: string;
    contentHash: string;
    mindId: string;
    title: string;
    kind: string;
  },
) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const at = "2026-10-01T12:00:00.000Z";
    db.run(
      `INSERT INTO agent_files (id, title, kind, path, document_id, folder_id, pairing_id, agent,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, 'pairing-1', 'Codex', ?, ?)`,
      [
        input.fileId,
        input.title,
        input.kind,
        `/tmp/${input.title}.${input.kind}`,
        input.documentId,
        at,
        at,
      ],
    );
    db.run(
      `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent,
         mind_id, created_at, updated_at)
       VALUES (?, ?, 1, ?, 128, 'v1', 'Codex', ?, ?, ?)`,
      [input.versionId, input.fileId, input.contentHash, input.mindId, at, at],
    );
  } finally {
    db.close();
  }
}

describe("earlier check Notes (#4170)", () => {
  // protects=readCheckDoc and checkStates read an earlier check Note, and re-checking it via checkItem or checkMind emits noteCheck.running, supports Stop, and never uses verification.documentId as evidence (#4170); fails_when=readCheckDoc misses the Note, noteCheck.running does not fire, Stop fails, or the checked PDF appears in evidence
  test("reads, re-checks with progress and Stop, and excludes verification.documentId via both checkItem and checkMind", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const evidenceTexts: string[] = [];
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(
        scriptedModel(
          (call: ModelCall) => {
            if (isCheckRun(call)) {
              for (const each of call.results) evidenceTexts.push(each.text);
            }
            return checkReply(call, PDF_PLANS);
          },
          { generate: checkGenerate(PDF_PLANS) },
        ),
      ).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });

    const pdfPath = join(sources, "Harbour report.pdf");
    await writeFile(pdfPath, PDF_BYTES);
    const [tides, pdf] = await addAndProcess(core, [
      await writeSourceFile(sources, "Tides.md", SOURCE_TIDES),
      pdfPath,
    ]);
    if (!tides || !pdf) throw new Error("Documents weren't added.");

    // Create an earlier check Note (pre-#4170) with a verification record pointing to the PDF.
    const mind = await core.createMind({ title: "Harbour report" });
    const note = await connectToMind(core, mind.id);
    writeMind(note, [
      {
        type: "paragraph",
        attrs: { id: "p-sup" },
        content: [{ type: "text", text: PDF_SUPPORTED }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-con" },
        content: [{ type: "text", text: PDF_CONTRADICTED }],
      },
    ]);
    note.doc.transact(() => {
      writeVerification(note.doc.getMap<unknown>(MIND_SETTINGS_FIELD), {
        documentId: pdf.id,
        documentName: pdf.name,
        pages: { "p-sup": 1, "p-con": 1 },
        claims: null,
        comments: false,
      });
    });
    await note.settled();

    linkEarlierCheckNote(dataDir, {
      fileId: "earlier-pdf-file",
      versionId: "earlier-pdf-v1",
      documentId: pdf.id,
      contentHash: pdf.contentHash,
      mindId: mind.id,
      title: "Harbour report",
      kind: "pdf",
    });

    const fileItem = { kind: "file", documentId: pdf.id } as const;
    const noteItem = { kind: "note", mindId: mind.id } as const;

    // 1. readCheckDoc and checkStates read the earlier check Note through earlierCheckNotes.ts.
    const doc = await core.readCheckDoc(fileItem);
    expect(doc?.targetId).toBe(mind.id);
    expect(doc?.of).toEqual({ kind: "file", documentId: pdf.id, contentHash: pdf.contentHash });
    expect(await core.checkStates([fileItem, noteItem])).toMatchObject([
      { kind: "not-checked", targetId: mind.id },
      { kind: "not-checked", targetId: mind.id },
    ]);

    // 2. Checking the earlier check Note via checkItem emits check.running ("whole-mind") and excludes the PDF.
    const runningEvents: NoteCheckRunningEvent[] = [];
    const unlisten = core.on("check.running", (event) => runningEvents.push(event));
    const start = await core.checkItem({ item: noteItem });
    unlisten();
    expect(appResult(start)).toMatchObject({ kind: "checked", claims: 2, checked: 2 });
    expect(runningEvents).toEqual([
      expect.objectContaining({ mindId: mind.id, action: "whole-mind", running: true }),
      expect.objectContaining({ mindId: mind.id, action: "whole-mind", running: false }),
    ]);
    expect(await core.checkStates([fileItem, noteItem])).toMatchObject([
      { kind: "checked", targetId: mind.id, total: 2, done: 2, look: 1 },
      { kind: "checked", targetId: mind.id, total: 2, done: 2, look: 1 },
    ]);
    // The PDF itself was never returned as evidence to the judge; Tides was.
    expect(evidenceTexts.length).toBeGreaterThan(0);
    expect(evidenceTexts.some((text) => text.includes("Tides"))).toBe(true);
    for (const text of evidenceTexts) {
      expect(text).not.toContain("Harbour report");
      expect(text).not.toContain(pdf.id);
    }

    // 3. Re-checking via core.checkMind ALSO leaves out verification.documentId (never self-evidence).
    evidenceTexts.length = 0;
    const mindResult = await core.checkMind({
      requestId: "recheck-earlier-pdf",
      mindId: mind.id,
      mode: "all",
    });
    expect(mindResult).toMatchObject({ kind: "checked", sentences: 2, checked: 2 });
    await note.settled();
    const spans = claimSpans(readMind(note), null);
    expect(spans.find((s) => s.sentence.text === PDF_CONTRADICTED)?.check.state).toBe(
      "contradicted",
    );
    expect(evidenceTexts.length).toBeGreaterThan(0);
    expect(evidenceTexts.some((text) => text.includes("Tides"))).toBe(true);
    for (const text of evidenceTexts) {
      expect(text).not.toContain("Harbour report");
      expect(text).not.toContain(pdf.id);
    }
  });

  // protects=stopping an earlier check Note mid-run via stopItemCheck cancels cleanly and clears running state (#4170); fails_when=listRunningChecks misses the run or stopItemCheck does not cancel it
  test("Stop mid-run cancels an earlier check Note and clears built-in running state", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    let releaseSecond!: () => void;
    let secondStarted!: () => void;
    const onSecondStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const waitSecond = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let judged = 0;
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(
        scriptedModel(
          (call: ModelCall) => {
            const reply = checkReply(call, PDF_PLANS);
            if (!isCheckRun(call)) return reply;
            judged += 1;
            if (judged === 2 && !("error" in reply)) {
              return { ...reply, pause: { after: 0, until: waitSecond, reached: secondStarted } };
            }
            return reply;
          },
          { generate: checkGenerate(PDF_PLANS) },
        ),
      ).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const pdfPath = join(sources, "Harbour report.pdf");
    await writeFile(pdfPath, PDF_BYTES);
    const [, pdf] = await addAndProcess(core, [
      await writeSourceFile(sources, "Tides.md", SOURCE_TIDES),
      pdfPath,
    ]);
    if (!pdf) throw new Error("PDF wasn't added.");

    const mind = await core.createMind({ title: "Harbour report" });
    const note = await connectToMind(core, mind.id);
    writeMind(note, [
      { type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text: PDF_SUPPORTED }] },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "text", text: PDF_CONTRADICTED }],
      },
    ]);
    note.doc.transact(() => {
      writeVerification(note.doc.getMap<unknown>(MIND_SETTINGS_FIELD), {
        documentId: pdf.id,
        documentName: pdf.name,
        pages: { p1: 1, p2: 1 },
        claims: null,
        comments: false,
      });
    });
    await note.settled();

    const item = { kind: "note", mindId: mind.id } as const;
    const pending = core.checkItem({ item });
    await onSecondStarted;

    expect((await core.listRunningChecks()).builtIn).toContainEqual(
      expect.objectContaining({ mindId: mind.id, action: "whole-mind" }),
    );
    expect(await core.checkStates([item])).toMatchObject([{ kind: "checking", targetId: mind.id }]);

    await core.stopItemCheck(item);
    releaseSecond();
    const start = await pending;
    expect(appResult(start)).toEqual({ kind: "cancelled" });
    expect((await core.listRunningChecks()).builtIn).toEqual([]);
  });

  // protects=exporting an earlier Word check Note (verification.comments=false) with checkComments=true writes comments on sentences that need a look in English and Chinese while keeping default opt-in behaviour when checkComments is omitted (#4170); fails_when=checkComments=true writes no comments, comments on supported sentences, or omits Chinese wording
  test.each([
    ["en", "Contradicted"],
    ["zh-CN", "与文档矛盾"],
  ] as const)(
    "exports an earlier Word check Note with checkComments: true in %s even when verification.comments is false",
    async (language, expectedLabel) => {
      const { core, report, dataDir } = await setUpWordVerify();
      await core.updateSettings({ user: { language } });
      const [doc] = await addAndProcess(core, [report]);
      if (!doc) throw new Error("Word file wasn't added.");

      // Import as an earlier Word check Note whose verification.comments defaults to false.
      const imported = await core.importWordFile({ path: report, origin: "someone-else" });
      if (!imported.ok) throw new Error("Word import failed.");
      const mindId = imported.mind.id;
      const note = await connectToMind(core, mindId);
      note.doc.transact(() => {
        writeVerification(note.doc.getMap<unknown>(MIND_SETTINGS_FIELD), {
          documentId: doc.id,
          documentName: doc.name,
          pages: {},
          claims: null,
          comments: false,
        });
      });
      await note.settled();

      linkEarlierCheckNote(dataDir, {
        fileId: `earlier-word-${language}`,
        versionId: `earlier-word-v1-${language}`,
        documentId: doc.id,
        contentHash: doc.contentHash,
        mindId,
        title: "Harbour report",
        kind: "docx",
      });

      const fileItem = { kind: "file", documentId: doc.id } as const;
      expect((await core.readCheckDoc(fileItem))?.targetId).toBe(mindId);

      const start = await core.checkItem({ item: fileItem });
      expect(appResult(start)).toMatchObject({ kind: "checked", claims: 4, checked: 4 });
      expect(await core.checkStates([fileItem])).toMatchObject([
        { kind: "checked", targetId: mindId, total: 4, done: 4, look: 3 },
      ]);

      const outDir = join(await createTempDataFolder(), "Exports");
      await mkdir(outDir, { recursive: true });
      await core.setOutputLocation(outDir);

      // Without checkComments: true, the Note's own verification.comments === false stays honoured.
      const withoutFlag = await core.saveMindExport(mindId, {
        format: "docx",
        commentFailedChecks: true,
      });
      expect(withoutFlag.status).toBe("saved");
      if (withoutFlag.status !== "saved") return;
      const xmlWithout =
        unzip(await readFile(withoutFlag.file.path))
          .get("word/comments.xml")
          ?.toString("utf8") ?? "";
      expect(xmlWithout).not.toContain('w:author="IncarnaMind"');

      // With checkComments: true (as the Word result card's ⋯ menu sends), comments are written
      // for the sentences that need a look, never the supported one, and once for what wasn't read.
      const withFlag = await core.saveMindExport(mindId, {
        format: "docx",
        commentFailedChecks: true,
        checkComments: true,
      });
      expect(withFlag.status).toBe("saved");
      if (withFlag.status !== "saved") return;
      const files = unzip(await readFile(withFlag.file.path));
      const commentsXml = files.get("word/comments.xml")?.toString("utf8") ?? "";
      const docXml = files.get("word/document.xml")?.toString("utf8") ?? "";
      const comments = [
        ...commentsXml.matchAll(
          /<w:comment w:id="(\d+)" w:author="([^"]*)"[^>]*>([\s\S]*?)<\/w:comment>/g,
        ),
      ].map(([, , author, body]) => ({
        author,
        text: [...(body ?? "").matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""),
      }));

      const ours = comments.filter((each) => each.author === "IncarnaMind");
      expect(ours).toHaveLength(4);
      expect(ours.some((each) => each.text.includes(expectedLabel))).toBe(true);
      expect(ours.some((each) => each.text.includes(SUPPORTED))).toBe(false);
      // Original file text, Dana Kim's comment and Priya Nair's tracked change stay intact.
      expect(comments).toContainEqual({ author: "Dana Kim", text: "Please confirm the source." });
      expect(docXml).toContain(THEIRS_ADDED);
      expect(docXml).toContain(CONTRADICTED);
      expect(docXml).toContain(DIFFERS);
      expect(docXml).toContain(NOT_FOUND);
    },
  );
});
