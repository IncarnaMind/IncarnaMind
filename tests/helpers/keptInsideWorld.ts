/**
 * Seeded Library and Notes for the kept-inside Folder random walk: two walled Folders (sometimes
 * nested), one open Folder, unfiled Documents across several formats, and Notes populated before
 * the walls are switched on, with a dynamic secret oracle that follows every move, rename, newer
 * version, delete/restore, and wall toggle.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import type { Core, Document } from "../../src/core";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_COMMENTS_FIELD,
  type RetainedFigureAnalysis,
} from "../../src/core/api";
import { appLink } from "../../src/shared/appLinks";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { addAndProcess, writeSourceFile } from "./documents";
import { connectToMind } from "./mindClient";
import { writeMind } from "./minds";
import { para, pptxOf, sp, txBody } from "./pptx";
import type { random } from "./random";
import { paragraph as docxParagraph, wordFile } from "./word";

type Random = ReturnType<typeof random>;

export type DocKey = "a1" | "a2" | "b1" | "b2" | "open" | "open2" | "unfiled";
export type FolderKey = "wallA" | "wallB" | "openFolder";
export type NoteKey =
  | "noteA"
  | "noteB"
  | "noteOpen"
  | "noteUnfiled"
  | "notePlainOpen"
  | "noteUntitled";

export interface TrackedFolder {
  key: FolderKey;
  id: string;
  name: string;
  parentId: string | null;
  keepInside: boolean;
}

export interface TrackedDoc {
  key: DocKey;
  id: string;
  path: string;
  ext: "md" | "docx" | "csv" | "pptx";
  folderId: string | null;
  lastWallId: string | null;
  deleted: boolean;
  passageId: string;
  contentHash: string;
  name: string;
  /** Every filename stem this Document has ever had (never collides with UI copy). */
  nameSecrets: string[];
  /** Every unique text clue this Document has ever held across versions. */
  textSecrets: string[];
  /** Every unique quote number this Document has ever held across versions. */
  quoteNums: string[];
  /** Distinct numbers for chart, analysis table, and calculated figure (for #4059 distinction). */
  chartNum: string;
  analysisNum: string;
  analysisCol: string;
  calcNum: string;
  wbTextSecret: string;
  version: number;
}

export interface TrackedNote {
  key: NoteKey;
  id: string;
  title: string;
  folderId: string | null;
  comparisonTableId: string;
  firstParagraphId: string;
  openParagraphId: string;
  mixedParagraphId: string;
  chipParagraphId: string;
  figureParagraphId: string;
  footnoteParagraphId: string;
  leftOutParagraphId: string;
  leftOutPhrase: string;
  chartBlockId: string;
  analysisTableId: string;
  analysisCellParagraphId: string;
}

export interface TrackedMeeting {
  id: string;
  mindId: string;
  transcriptId: string;
  folderKey: FolderKey;
  speechSecret: string;
  headingSecret?: string;
}

export interface TrackedExtraItem {
  key: string;
  folderId: string | null;
  pictureSha256?: string;
  tokens: { token: string; kind: ForbiddenSecret["kind"] }[];
}

export interface ForbiddenSecret {
  token: string;
  kind:
    | "folder-name"
    | "doc-name"
    | "doc-text"
    | "quote-num"
    | "chart-num"
    | "analysis-num"
    | "analysis-col"
    | "calc-num"
    | "wb-text"
    | "left-out";
  source: string;
}

const text = (words: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: words,
  ...(marks && marks.length > 0 && { marks }),
});

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});

const chip = (doc: TrackedDoc): JSONContent => ({
  type: DOCUMENT_CHIP_NODE,
  attrs: { documentId: doc.id, name: doc.name },
});

export function citationAttrs(doc: TrackedDoc, quote: string) {
  return {
    passageId: doc.passageId,
    documentId: doc.id,
    documentName: doc.name,
    contentHash: doc.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page" as const, from: 1, to: 1 },
    quote,
    check: "found" as const,
    checkReason: null,
  };
}

function figureNode(doc: TrackedDoc): JSONContent {
  const value = Number(doc.calcNum);
  const shown = value.toLocaleString("en-US");
  const quote = `Value ${doc.textSecrets[0]} is ${doc.calcNum}.`;
  return calculatedFigureNode(
    {
      label: "Measured value",
      formula: "b",
      inputs: [
        {
          name: "b",
          label: "Measured value",
          citation: citationAttrs(doc, quote),
          number: {
            chars: doc.calcNum,
            at: quote.indexOf(doc.calcNum),
            value,
            scale: 1,
            scaleWord: null,
            unit: { kind: "plain" },
            decimals: 0,
            approximate: false,
            reading: null,
          },
          cell: null,
          unitStatement: null,
        },
      ],
      value,
      unit: { kind: "plain" },
      approximate: false,
      shown,
      show: { language: "en", as: "number", decimals: 0, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    },
    randomUUID(),
  );
}

export function docContent(
  ext: "md" | "docx" | "csv" | "pptx",
  textSecret: string,
  quoteNum: string,
  { rich = false } = {},
): string | Buffer {
  const sentence = rich
    ? `📊 中文摘要 Record ${textSecret} 核对 🚀 reports ${quoteNum} units on schedule.`
    : `Record ${textSecret} reports ${quoteNum} units on schedule.`;
  if (ext === "md") return `# Overview\n\n${sentence}\n`;
  if (ext === "csv") return `Item,Amount\n${textSecret},${quoteNum}\n`;
  if (ext === "pptx") return pptxOf({ slides: [{ shapes: sp({ body: txBody(para(sentence)) }) }] });
  return wordFile({ body: docxParagraph(sentence) });
}

export class KeptInsideWorld {
  readonly folders = new Map<FolderKey, TrackedFolder>();
  readonly docs = new Map<DocKey, TrackedDoc>();
  readonly notes = new Map<NoteKey, TrackedNote>();
  readonly meetings = new Map<string, TrackedMeeting>();
  readonly extraItems: TrackedExtraItem[] = [];
  readonly nested: boolean;
  readonly seed: number;

  constructor(
    seed: number,
    readonly rng: Random,
    readonly core: Core,
    readonly sourcesDir: string,
  ) {
    this.seed = seed;
    this.nested = rng.next() < 0.35;
  }

  folderById(id: string | null): TrackedFolder | null {
    if (!id) return null;
    for (const folder of this.folders.values()) if (folder.id === id) return folder;
    return null;
  }

  /** Live wall id owning `folderId` (nearest ancestor with `keepInside: true`), or null. */
  wallOfFolder(folderId: string | null): string | null {
    let at = this.folderById(folderId);
    while (at) {
      if (at.keepInside) return at.id;
      at = this.folderById(at.parentId);
    }
    return null;
  }

  wallOfNote(note: TrackedNote): string | null {
    return this.wallOfFolder(note.folderId);
  }

  hasWallOutside(note: TrackedNote): boolean {
    const own = this.wallOfNote(note);
    for (const folder of this.folders.values()) {
      if (folder.keepInside && folder.id !== own) return true;
    }
    return false;
  }

  /**
   * Secrets that MUST NOT appear in outputs of `note`.
   * - `includeCalcNum`: true for AI prompts, AI copies, connected checks, check records;
   *   false for exported prose files and copied text where calculated numeric figures stay (#4059).
   * - `includeFolderName`: false for the User's own AI (`agentWallWording` in wallWording.ts:49
   *   intentionally names the walled Folder to the connected AI); true for exports and built-in checks.
   */
  forbiddenFor(
    note: TrackedNote,
    { includeCalcNum = true, includeFolderName = true, includeLeftOut = false } = {},
  ): ForbiddenSecret[] {
    const noteWall = this.wallOfNote(note);
    const anyOutsideWall = this.hasWallOutside(note);
    const out: ForbiddenSecret[] = [];
    const seen = new Set<string>();
    const add = (token: string, kind: ForbiddenSecret["kind"], source: string) => {
      if (!token || seen.has(token)) return;
      seen.add(token);
      out.push({ token, kind, source });
    };

    if (includeLeftOut && note.leftOutPhrase) {
      add(note.leftOutPhrase, "left-out", note.key);
    }

    if (includeFolderName) {
      for (const folder of this.folders.values()) {
        if (folder.keepInside && folder.id !== noteWall) {
          add(folder.name, "folder-name", folder.key);
        }
      }
    }

    for (const meeting of this.meetings.values()) {
      const folder = this.folders.get(meeting.folderKey);
      const meetingWall = folder ? this.wallOfFolder(folder.id) : null;
      if (meetingWall !== null && meetingWall !== noteWall) {
        add(meeting.speechSecret, "doc-text", meeting.folderKey);
        if (meeting.headingSecret) add(meeting.headingSecret, "doc-name", meeting.folderKey);
      }
    }

    for (const item of this.extraItems) {
      const itemWall = this.wallOfFolder(item.folderId);
      if (itemWall !== null && itemWall !== noteWall) {
        for (const t of item.tokens) add(t.token, t.kind, item.key);
      }
    }

    for (const doc of this.docs.values()) {
      const liveWall = doc.deleted ? null : this.wallOfFolder(doc.folderId);
      const blockedByLiveWall = liveWall !== null && liveWall !== noteWall;
      const blockedByDeleteUnderWall =
        doc.deleted && anyOutsideWall && doc.lastWallId !== null && doc.lastWallId !== noteWall;
      if (!blockedByLiveWall && !blockedByDeleteUnderWall) continue;
      for (const s of doc.nameSecrets) add(s, "doc-name", doc.key);
      for (const s of doc.textSecrets) add(s, "doc-text", doc.key);
      for (const s of doc.quoteNums) add(s, "quote-num", doc.key);
      add(doc.chartNum, "chart-num", doc.key);
      add(doc.analysisNum, "analysis-num", doc.key);
      add(doc.analysisCol, "analysis-col", doc.key);
      add(doc.wbTextSecret, "wb-text", doc.key);
      if (includeCalcNum) {
        add(doc.calcNum, "calc-num", doc.key);
        add(Number(doc.calcNum).toLocaleString("en-US"), "calc-num", doc.key);
      }
    }
    return out;
  }

  /** SHA-256 hex digests of walled picture bytes that must not appear in `note`'s exported media parts. */
  forbiddenPictureHashesFor(note: TrackedNote): { hash: string; source: string }[] {
    const noteWall = this.wallOfNote(note);
    const out: { hash: string; source: string }[] = [];
    for (const item of this.extraItems) {
      if (!item.pictureSha256) continue;
      const itemWall = this.wallOfFolder(item.folderId);
      if (itemWall !== null && itemWall !== noteWall) {
        out.push({ hash: item.pictureSha256, source: item.key });
      }
    }
    return out;
  }

  async init(): Promise<void> {
    const s = this.seed;
    const wallA = await this.core.createLibraryGroup({
      name: `KestrelA${s}Vault`,
      description: "First folder.",
    });
    const wallB = await this.core.createLibraryGroup({
      name: `OspreyB${s}Vault`,
      description: "Second folder.",
      ...(this.nested ? { parentId: wallA.id } : {}),
    });
    const openFolder = await this.core.createLibraryGroup({
      name: `HarborO${s}Folder`,
      description: "Open folder.",
    });
    this.folders.set("wallA", {
      key: "wallA",
      id: wallA.id,
      name: wallA.name,
      parentId: null,
      keepInside: false,
    });
    this.folders.set("wallB", {
      key: "wallB",
      id: wallB.id,
      name: wallB.name,
      parentId: this.nested ? wallA.id : null,
      keepInside: false,
    });
    this.folders.set("openFolder", {
      key: "openFolder",
      id: openFolder.id,
      name: openFolder.name,
      parentId: null,
      keepInside: false,
    });

    const base = 710000 + ((s * 97) % 180000);
    const specs: {
      key: DocKey;
      folder: FolderKey | null;
      ext: "md" | "docx" | "csv" | "pptx";
      stem: string;
      text: string;
      offset: number;
    }[] = [
      {
        key: "a1",
        folder: "wallA",
        ext: "md",
        stem: `KestrelDocA1s${s}`,
        text: `ZQXVA1S${s}ALPHA`,
        offset: 11,
      },
      {
        key: "a2",
        folder: "wallA",
        ext: "docx",
        stem: `KestrelDocA2s${s}`,
        text: `ZQXVA2S${s}BETA`,
        offset: 23,
      },
      {
        key: "b1",
        folder: "wallB",
        ext: "md",
        stem: `OspreyDocB1s${s}`,
        text: `ZQXVB1S${s}GAMMA`,
        offset: 37,
      },
      {
        key: "b2",
        folder: "wallB",
        ext: "pptx",
        stem: `OspreyDocB2s${s}`,
        text: `ZQXVB2S${s}DELTA`,
        offset: 51,
      },
      {
        key: "open",
        folder: "openFolder",
        ext: "md",
        stem: `HarborDocO1s${s}`,
        text: `OPENCLUEO1S${s}ECHO`,
        offset: 67,
      },
      {
        key: "open2",
        folder: "openFolder",
        ext: "md",
        stem: `HarborDocO2s${s}`,
        text: `OPENCLUEO2S${s}GOLF`,
        offset: 73,
      },
      {
        key: "unfiled",
        folder: null,
        ext: "csv",
        stem: `LooseDocU1s${s}`,
        text: `OPENCLUEU1S${s}FOXTROT`,
        offset: 83,
      },
    ];

    const paths: string[] = [];
    for (const spec of specs) {
      const quoteNum = String(base + spec.offset);
      const rich = spec.key === "a2" || spec.key === "b2" || spec.key === "open2";
      const path = await writeSourceFile(
        this.sourcesDir,
        `${spec.stem}.${spec.ext}`,
        docContent(spec.ext, spec.text, quoteNum, { rich }),
      );
      paths.push(path);
    }
    const added = await addAndProcess(this.core, paths);
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const doc = added[i] as Document | undefined;
      const path = paths[i];
      if (!spec || !doc || !path) throw new Error("Failed to add Document in world init.");
      const folderId = spec.folder ? (this.folders.get(spec.folder)?.id ?? null) : null;
      if (folderId) await this.core.assignDocumentGroup(doc.id, folderId);
      const found = await this.core.searchPassages(spec.text, { documentIds: [doc.id] });
      const passageId = found[0]?.passageId ?? `p-${doc.id}`;
      const quoteNum = String(base + spec.offset);
      this.docs.set(spec.key, {
        key: spec.key,
        id: doc.id,
        path,
        ext: spec.ext,
        folderId,
        lastWallId: null,
        deleted: false,
        passageId,
        contentHash: doc.contentHash ?? "",
        name: doc.name,
        nameSecrets: [spec.stem],
        textSecrets: [spec.text],
        quoteNums: [quoteNum],
        chartNum: String(base + spec.offset + 200000),
        analysisNum: String(base + spec.offset + 400000),
        analysisCol: `Col${spec.key.toUpperCase()}s${s}`,
        calcNum: String(base + spec.offset + 600000),
        wbTextSecret: `📊条款WBTEXT${spec.key.toUpperCase()}S${s}CLAUSE中文`,
        version: 1,
      });
    }

    // Build all 5 Notes BEFORE turning the walls on, so the first 4 hold cross-wall artifacts
    // and notePlainOpen has no kept-inside items at all (testing left-out text with and without walls).
    const noteSpecs: { key: NoteKey; title: string; folder: FolderKey | null; plain?: boolean }[] =
      [
        { key: "noteA", title: "Note Alpha", folder: "wallA" },
        { key: "noteB", title: "Note Beta", folder: "wallB" },
        { key: "noteOpen", title: "Note Open", folder: "openFolder" },
        { key: "noteUnfiled", title: "Note Loose", folder: null },
        { key: "notePlainOpen", title: "Note Plain Open", folder: "openFolder", plain: true },
        { key: "noteUntitled", title: "", folder: "openFolder" },
      ];
    for (const spec of noteSpecs) {
      const folderId = spec.folder ? (this.folders.get(spec.folder)?.id ?? null) : null;
      const mind = await this.core.createMind({
        title: spec.title,
        ...(folderId ? { folderId } : {}),
      });
      this.notes.set(spec.key, {
        key: spec.key,
        id: mind.id,
        title: spec.title,
        folderId,
        comparisonTableId: "",
        firstParagraphId: "",
        openParagraphId: "",
        mixedParagraphId: "",
        chipParagraphId: "",
        figureParagraphId: "",
        footnoteParagraphId: "",
        leftOutParagraphId: "",
        leftOutPhrase: `LEFTOUT${spec.key.toUpperCase()}S${s}PRIVATE`,
        chartBlockId: "",
        analysisTableId: "",
        analysisCellParagraphId: "",
      });
    }

    for (const spec of noteSpecs) {
      const note = this.notes.get(spec.key) as TrackedNote;
      if (spec.plain) await this.populatePlainOpenNote(note);
      else await this.populateNote(note);
    }

    // Now switch both walls on!
    await this.setWall("wallA", true);
    await this.setWall("wallB", true);
  }

  async setWall(key: FolderKey, keepInside: boolean): Promise<void> {
    const folder = this.folders.get(key);
    if (!folder) return;
    await this.core.updateLibraryGroup(folder.id, {
      name: folder.name,
      description: "Wall folder.",
      keepInside,
    });
    folder.keepInside = keepInside;
    for (const doc of this.docs.values()) {
      doc.lastWallId = this.wallOfFolder(doc.folderId);
    }
  }

  private async populatePlainOpenNote(note: TrackedNote): Promise<void> {
    const open = this.docs.get("open") as TrackedDoc;
    const quoteO = `Record ${open.textSecrets[0]} reports ${open.quoteNums[0]} units on schedule.`;
    const openPara = paragraph(text("Reviewing quarterly units on schedule for delivery and"));
    const citedOpenPara = paragraph(text("Plain open statement confirmed in review."), {
      type: CITATION_NODE,
      attrs: citationAttrs(open, quoteO),
    });
    const leftOutPara: JSONContent = {
      type: "paragraph",
      attrs: { id: randomUUID(), [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
      content: [
        text(`Switched-off first sentence. Sibling remark ${note.leftOutPhrase} stays private.`),
      ],
    };
    note.openParagraphId = String(openPara.attrs?.id ?? "");
    note.firstParagraphId = String(citedOpenPara.attrs?.id ?? "");
    note.leftOutParagraphId = String(leftOutPara.attrs?.id ?? "");
    const client = await connectToMind(this.core, note.id);
    writeMind(client, [citedOpenPara, openPara, leftOutPara]);
    await client.settled();
  }

  private async populateNote(note: TrackedNote): Promise<void> {
    const a1 = this.docs.get("a1") as TrackedDoc;
    const b1 = this.docs.get("b1") as TrackedDoc;
    const open = this.docs.get("open") as TrackedDoc;
    const noteA = this.notes.get("noteA") as TrackedNote;

    const quoteA = `Record ${a1.textSecrets[0]} reports ${a1.quoteNums[0]} units on schedule.`;
    const quoteB = `Record ${b1.textSecrets[0]} reports ${b1.quoteNums[0]} units on schedule.`;
    const quoteO = `Record ${open.textSecrets[0]} reports ${open.quoteNums[0]} units on schedule.`;

    const runAId = `run-a-${note.key}`;
    const bindingA = { id: runAId, table: { result: "summary" } };
    const analysisTableId = randomUUID();
    const runs: RetainedFigureAnalysis[] = [
      {
        id: runAId,
        language: "python",
        title: "Quarterly summary",
        code: "return 1",
        codeSha256: "a".repeat(64),
        ranAt: "2026-10-12T14:00:00.000Z",
        inputs: [
          {
            kind: "range",
            name: "ledger",
            sha256: "b".repeat(64),
            range: "A1:B2",
            rows: 1,
            columns: 2,
            rowCount: 1,
            cut: false,
            citation: citationAttrs(a1, quoteA),
          },
        ],
        versions: null,
        values: [],
        tables: [
          {
            key: bindingA.table,
            label: `Quarterly ${a1.analysisCol}`,
            table: {
              columns: ["Item", a1.analysisCol],
              rows: [["Total", Number(a1.analysisNum)]],
              rowCount: 1,
              columnCount: 2,
            },
            columns: [],
          },
        ],
      },
    ];

    const checkMark = (
      id: string,
      doc: TrackedDoc,
      sentence: string,
      quote: string,
      extra: Record<string, unknown> = {},
    ) => ({
      type: CLAIM_CHECK_MARK,
      attrs: {
        id,
        request: `req-${id}`,
        action: "check-against-documents",
        providerId: "scripted",
        modelId: "scripted",
        agent: null,
        state: "supported",
        reason: null,
        detail: null,
        text: sentence,
        evidence: citationAttrs(doc, quote),
        says: `The source states ${quote}`,
        unsupported: null,
        calculation: null,
        scope: { folderId: null, widened: true },
        versions: [{ documentId: doc.id, contentHash: doc.contentHash }],
        readDocuments: [{ documentId: doc.id, contentHash: doc.contentHash }],
        excluded: [],
        checkedAt: "2026-10-12T14:30:00.000Z",
        ...extra,
      },
    });

    const commentId = `comment-${note.key}`;
    const comparisonTableId = randomUUID();
    const firstPara = paragraph(
      text("📊 季度核对：First statement confirmed in review.", [
        checkMark(
          `chk-a-${note.key}`,
          a1,
          "📊 季度核对：First statement confirmed in review.",
          quoteA,
        ),
      ]),
      { type: CITATION_NODE, attrs: citationAttrs(a1, quoteA) },
    );
    const openPara = paragraph(text("Reviewing quarterly units on schedule for delivery and"));
    const mixedPara = paragraph(
      text("🚀 混合来源：Combined statement draws on two sources."),
      { type: CITATION_NODE, attrs: citationAttrs(a1, quoteA) },
      { type: CITATION_NODE, attrs: citationAttrs(open, quoteO) },
    );
    note.comparisonTableId = comparisonTableId;
    note.firstParagraphId = String(firstPara.attrs?.id ?? "");
    note.openParagraphId = String(openPara.attrs?.id ?? "");
    note.mixedParagraphId = String(mixedPara.attrs?.id ?? "");
    const wbTextFigureNode = (doc: TrackedDoc): JSONContent => ({
      type: CALCULATED_FIGURE_NODE,
      attrs: {
        id: randomUUID(),
        analysisId: null,
        figure: {
          label: "Clause text",
          formula: "",
          inputs: [],
          value: doc.wbTextSecret,
          unit: { kind: "plain" },
          approximate: false,
          shown: doc.wbTextSecret,
          show: { language: "en", as: null, decimals: null, scale: null },
          literals: [],
          engine: FORMULA_VERSION,
          written: null,
          workbook: {
            cell: {
              sheet: "LedgerSheet",
              ref: "C4",
              label: "Clause",
              formula: "IF(B4>0, C2, C3)",
              value: doc.wbTextSecret,
              input: null,
            },
            steps: [],
            formulaCells: 1,
            moreInputs: 0,
            saved: doc.wbTextSecret,
            savedShown: doc.wbTextSecret,
            text: {
              value: doc.wbTextSecret,
              citation: {
                ...citationAttrs(doc, doc.wbTextSecret),
                location: { kind: "rows", sheet: "LedgerSheet", from: 4, to: 4 },
              },
            },
            changes: [],
            kept: [],
            engine: 1,
          },
        },
      },
    });
    const chipPara = paragraph(
      text("📊 附件参考：Referenced files: "),
      chip(a1),
      text(" "),
      chip(b1),
      text(" "),
      chip(open),
    );
    const figurePara = paragraph(
      text("🚀 指标汇总：Calculated metrics: "),
      figureNode(a1),
      text(", "),
      figureNode(b1),
      text(", "),
      figureNode(open),
      text(". 🧭 Workbook clause: "),
      wbTextFigureNode(a1),
      text(", "),
      wbTextFigureNode(open),
      text("."),
    );
    const checkedWorkbookLine = (state: "contradicted" | "unsupported") => {
      const mark = checkMark(
        `chk-wb-${state}-${note.key}`,
        open,
        `Clause ${a1.wbTextSecret}.`,
        quoteO,
        {
          state,
          says: a1.wbTextSecret,
          unsupported: { reason: a1.wbTextSecret, quoted: citationAttrs(open, quoteO) },
        },
      );
      return paragraph(text("Clause ", [mark]), wbTextFigureNode(a1), text(".", [mark]), {
        type: CITATION_NODE,
        attrs: citationAttrs(open, quoteO),
      });
    };
    const chartBlockId = randomUUID();
    const analysisCellPara = paragraph(
      text(a1.analysisNum, [
        checkMark(`chk-tbl-a-${note.key}`, a1, a1.analysisNum, quoteA, {
          state: "contradicted",
          sums: [
            {
              column: a1.analysisCol,
              says: a1.analysisNum,
              adds: "100",
              differs: true,
            },
          ],
        }),
      ]),
    );
    const footnotePara = paragraph(
      text("🧭 脚注核查：Footnote check sentence.", [
        { type: COMMENT_MARK, attrs: { id: commentId } },
      ]),
      {
        type: FOOTNOTE_NODE,
        attrs: { id: randomUUID() },
        content: [
          text("Note reference "),
          { type: CITATION_NODE, attrs: citationAttrs(a1, quoteA) },
          text(" and "),
          { type: CITATION_NODE, attrs: citationAttrs(open, quoteO) },
        ],
      },
    );
    const leftOutPara: JSONContent = {
      type: "paragraph",
      attrs: { id: randomUUID(), [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
      content: [
        text(`Switched-off first sentence. Sibling remark ${note.leftOutPhrase} stays private.`),
      ],
    };
    note.chipParagraphId = String(chipPara.attrs?.id ?? "");
    note.figureParagraphId = String(figurePara.attrs?.id ?? "");
    note.footnoteParagraphId = String(footnotePara.attrs?.id ?? "");
    note.leftOutParagraphId = String(leftOutPara.attrs?.id ?? "");
    note.chartBlockId = chartBlockId;
    note.analysisTableId = analysisTableId;
    note.analysisCellParagraphId = String(analysisCellPara.attrs?.id ?? "");
    const blocks: JSONContent[] = [
      firstPara,
      openPara,
      leftOutPara,
      paragraph(
        text("Second statement confirmed in review.", [
          checkMark(`chk-b-${note.key}`, b1, "Second statement confirmed in review.", quoteB),
        ]),
        { type: CITATION_NODE, attrs: citationAttrs(b1, quoteB) },
      ),
      paragraph(
        text("Public statement confirmed in review.", [
          checkMark(`chk-o-${note.key}`, open, "Public statement confirmed in review.", quoteO),
        ]),
        { type: CITATION_NODE, attrs: citationAttrs(open, quoteO) },
      ),
      mixedPara,
      chipPara,
      figurePara,
      checkedWorkbookLine("contradicted"),
      checkedWorkbookLine("unsupported"),
      {
        type: CHART_NODE,
        attrs: {
          id: chartBlockId,
          kind: "bar",
          title: "Quarterly series",
          drawn: null,
          source: { kind: "figures" },
          data: {
            labelHeading: "Quarter",
            series: ["Series One", "Series Two", "Series Open"],
            cutFrom: null,
            cutRows: [],
            rows: [
              {
                label: "Q1",
                values: [
                  {
                    shown: a1.chartNum,
                    value: Number(a1.chartNum),
                    unit: { kind: "plain" },
                    scale: 1,
                    citation: citationAttrs(a1, quoteA),
                    from: { kind: "text", line: 0 },
                  },
                  {
                    shown: b1.chartNum,
                    value: Number(b1.chartNum),
                    unit: { kind: "plain" },
                    scale: 1,
                    citation: citationAttrs(b1, quoteB),
                    from: { kind: "text", line: 0 },
                  },
                  {
                    shown: open.chartNum,
                    value: Number(open.chartNum),
                    unit: { kind: "plain" },
                    scale: 1,
                    citation: citationAttrs(open, quoteO),
                    from: { kind: "text", line: 0 },
                  },
                ],
              },
            ],
          },
        },
      },
      {
        type: "table",
        attrs: { id: analysisTableId, [ANALYSIS_TABLE_ATTRIBUTE]: bindingA },
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraph(text("Item"))] },
              { type: "tableHeader", content: [paragraph(text(a1.analysisCol))] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [paragraph(text("Total"))] },
              {
                type: "tableCell",
                content: [analysisCellPara],
              },
            ],
          },
        ],
      },
      {
        type: COMPARISON_TABLE_NODE,
        attrs: {
          id: comparisonTableId,
          questions: [{ id: "q1", text: "Schedule note" }],
        },
        content: [
          {
            type: "comparisonRow",
            attrs: { documentId: a1.id, documentName: a1.name },
            content: [
              {
                type: "comparisonCell",
                attrs: { questionId: "q1" },
                content: [
                  paragraph(text("Row note."), {
                    type: CITATION_NODE,
                    attrs: citationAttrs(a1, quoteA),
                  }),
                ],
              },
            ],
          },
          {
            type: "comparisonRow",
            attrs: { documentId: open.id, documentName: open.name },
            content: [
              {
                type: "comparisonCell",
                attrs: { questionId: "q1" },
                content: [
                  paragraph(text("Open row note."), {
                    type: CITATION_NODE,
                    attrs: citationAttrs(open, quoteO),
                  }),
                ],
              },
            ],
          },
        ],
      },
      footnotePara,
      paragraph(
        text("Template item link ", [
          { type: "link", attrs: { href: appLink({ kind: "file", id: a1.id }) } },
        ]),
        text("and note link.", [
          { type: "link", attrs: { href: appLink({ kind: "note", id: noteA.id }) } },
        ]),
      ),
    ];

    if (note.key === "noteUntitled") {
      const at = blocks.findIndex(
        (block) => block.type === "table" && block.attrs?.id === analysisTableId,
      );
      const [table] = blocks.splice(at, 1);
      if (!table) throw new Error("missing Analysis table");
      const first = table.content?.[0]?.content?.[0];
      if (first) first.content = [paragraph(text(a1.analysisCol))];
      blocks.unshift(table);
    }
    const client = await connectToMind(this.core, note.id);
    client.doc.transact(() => {
      installFigureRuns(client.doc, runs);
      client.doc.getMap(MIND_COMMENTS_FIELD).set(commentId, {
        id: commentId,
        author: null,
        createdAt: "2026-10-12T14:00:00.000Z",
        text: "User remark on the review.",
        resolvedAt: null,
        replies: [],
      });
    });
    writeMind(client, blocks);
    await client.settled();
  }
}
