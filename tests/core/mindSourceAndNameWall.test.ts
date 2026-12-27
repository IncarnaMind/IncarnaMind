/**
 * Work-wall gating for "Use as a source" snapshots (`src/core/mindSources.ts`) and untitled Note
 * names read from the first line (`givenMindName`, shared with `gatedAutoTitle` for source copies,
 * joined Transcript renames, and new Transcript names).
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import type { Core, Document } from "../../src/core";
import type { SystemCalendarEvent } from "../../src/core/adapters";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  type RetainedFigureAnalysis,
} from "../../src/core/api";
import { createFakeSystemCalendar } from "../../src/core/calendars/fakeSystem";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { wholeMind } from "../helpers/editing";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { judgesNothing, scriptedModel, scriptedModels } from "../helpers/models";
import {
  inProcessTranscriber,
  NO_TRANSCRIPTION_FILES,
  savedCues,
  stoppedMeeting,
  transcribingCore,
  transcriptRead,
  until,
} from "../helpers/transcription";

const citeOf = (doc: Document, passageId: string, quote: string) => ({
  passageId,
  documentId: doc.id,
  documentName: doc.name,
  contentHash: doc.contentHash,
  pageFrom: 1,
  pageTo: 1,
  location: { kind: "page" as const, from: 1, to: 1 },
  quote,
  check: "found" as const,
  checkReason: null,
});

const numFigureOf = (doc: Document, passageId: string, quote: string, value: number) =>
  calculatedFigureNode(
    {
      label: "Metric",
      formula: "x",
      inputs: [
        {
          name: "x",
          label: "Metric",
          citation: citeOf(doc, passageId, quote),
          number: {
            chars: String(value),
            at: Math.max(0, quote.indexOf(String(value))),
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
      shown: value.toLocaleString("en-US"),
      show: { language: "en", as: "number", decimals: 0, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    },
    randomUUID(),
  );

const wbTextFigureOf = (doc: Document, passageId: string, textValue: string): JSONContent => ({
  type: CALCULATED_FIGURE_NODE,
  attrs: {
    id: randomUUID(),
    analysisId: null,
    figure: {
      label: "Clause",
      formula: "",
      inputs: [],
      value: textValue,
      unit: { kind: "plain" },
      approximate: false,
      shown: textValue,
      show: { language: "en", as: null, decimals: null, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
      workbook: {
        cell: {
          sheet: "Terms",
          ref: "B2",
          label: "Clause",
          formula: "B1",
          value: textValue,
          input: null,
        },
        steps: [],
        formulaCells: 1,
        moreInputs: 0,
        saved: textValue,
        savedShown: textValue,
        text: {
          value: textValue,
          citation: {
            ...citeOf(doc, passageId, textValue),
            location: { kind: "rows", sheet: "Terms", from: 2, to: 2 },
          },
        },
        changes: [],
        kept: [],
        engine: 1,
      },
    },
  },
});

const para = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});

const txt = (text: string): JSONContent => ({ type: "text", text });

const chip = (doc: Document): JSONContent => ({
  type: DOCUMENT_CHIP_NODE,
  attrs: { documentId: doc.id, name: doc.name },
});

async function setupWorld() {
  const dataDir = await createTempDataFolder();
  const sourcesDir = await createSourceFolder();
  const clock = manualClock("2026-10-12T10:00:00.000Z");
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const engine = inProcessTranscriber({
    lines: ["Short voice memo line for testing."],
    theirLines: ["Short voice memo line for testing."],
  });
  const core = startCore(dataDir, {
    now: clock.now,
    audioCapture: capture,
    transcriber: engine.transcriber,
    transcriptionModelSource: NO_TRANSCRIPTION_FILES,
    transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
  });
  await core.updateSettings({ device: { meetingNoticeAccepted: true } });

  const wallA = await core.createLibraryGroup({ name: "VaultAlphaName", description: "" });
  const wallB = await core.createLibraryGroup({ name: "VaultBetaName", description: "" });
  const openFolder = await core.createLibraryGroup({ name: "OpenHarborFolder", description: "" });

  const pathA = await writeSourceFile(
    sourcesDir,
    "SecretAlphaDoc.md",
    "# Alpha\n\nSecretAlphaText value 712345 on file.\n",
  );
  const pathB = await writeSourceFile(
    sourcesDir,
    "SecretBetaDoc.md",
    "# Beta\n\nSecretBetaText value 823456 on file.\n",
  );
  const pathO = await writeSourceFile(
    sourcesDir,
    "PublicOpenDoc.md",
    "# Open\n\nPublicOpenText value 511111 on file.\n",
  );
  const [docA, docB, docO] = (await addAndProcess(core, [pathA, pathB, pathO])) as [
    Document,
    Document,
    Document,
  ];
  await core.assignDocumentGroup(docA.id, wallA.id);
  await core.assignDocumentGroup(docB.id, wallB.id);
  await core.assignDocumentGroup(docO.id, openFolder.id);

  const pA = (await core.searchPassages("SecretAlphaText", { documentIds: [docA.id] }))[0]
    ?.passageId as string;
  const pB = (await core.searchPassages("SecretBetaText", { documentIds: [docB.id] }))[0]
    ?.passageId as string;
  const pO = (await core.searchPassages("PublicOpenText", { documentIds: [docO.id] }))[0]
    ?.passageId as string;

  const hear = (ms: number) => {
    for (let at = 0; at < ms; at += 500) {
      clock.advance(500);
      capture.push("microphone", 500, false);
      capture.push("system", 500, true);
    }
    for (let at = 0; at < 1000; at += 500) {
      clock.advance(500);
      capture.push("microphone", 500, true);
      capture.push("system", 500, true);
    }
  };

  return {
    core,
    dataDir,
    clock,
    wallA,
    wallB,
    openFolder,
    docA,
    docB,
    docO,
    pA,
    pB,
    pO,
    hear,
  };
}

async function populateRichNote(
  core: Core,
  mindId: string,
  docs: {
    docA: Document;
    pA: string;
    docB: Document;
    pB: string;
    docO: Document;
    pO: string;
  },
) {
  const quoteA = "SecretAlphaText value 712345 on file.";
  const quoteB = "SecretBetaText value 823456 on file.";
  const quoteO = "PublicOpenText value 511111 on file.";

  const runAId = `run-a-${randomUUID()}`;
  const runOId = `run-o-${randomUUID()}`;
  const bindingA = { id: runAId, table: { result: "a" } };
  const bindingO = { id: runOId, table: { result: "o" } };
  const tableAId = randomUUID();
  const tableOId = randomUUID();

  const runs: RetainedFigureAnalysis[] = [
    {
      id: runAId,
      language: "python",
      title: "Alpha table",
      code: "return 1",
      codeSha256: "a".repeat(64),
      ranAt: "2026-10-12T10:00:00.000Z",
      inputs: [
        {
          kind: "range",
          name: "alpha",
          sha256: "b".repeat(64),
          range: "A1:B2",
          rows: 1,
          columns: 2,
          rowCount: 1,
          cut: false,
          citation: citeOf(docs.docA, docs.pA, quoteA),
        },
      ],
      versions: null,
      values: [],
      tables: [
        {
          key: bindingA.table,
          label: "Alpha",
          table: {
            columns: ["Item", "SecretAlphaCol"],
            rows: [["Total", 912345]],
            rowCount: 1,
            columnCount: 2,
          },
          columns: [],
        },
      ],
    },
    {
      id: runOId,
      language: "python",
      title: "Open table",
      code: "return 1",
      codeSha256: "c".repeat(64),
      ranAt: "2026-10-12T10:00:00.000Z",
      inputs: [
        {
          kind: "range",
          name: "open",
          sha256: "d".repeat(64),
          range: "A1:B2",
          rows: 1,
          columns: 2,
          rowCount: 1,
          cut: false,
          citation: citeOf(docs.docO, docs.pO, quoteO),
        },
      ],
      versions: null,
      values: [],
      tables: [
        {
          key: bindingO.table,
          label: "Open",
          table: {
            columns: ["Item", "OpenMetricCol"],
            rows: [["Total", 611111]],
            rowCount: 1,
            columnCount: 2,
          },
          columns: [],
        },
      ],
    },
  ];

  const blocks: JSONContent[] = [
    para(txt("User written overview stays intact.")),
    para(txt("Files: "), chip(docs.docA), txt(", "), chip(docs.docB), txt(", "), chip(docs.docO)),
    para(
      txt("Numbers: "),
      numFigureOf(docs.docA, docs.pA, quoteA, 712345),
      txt(", "),
      numFigureOf(docs.docB, docs.pB, quoteB, 823456),
      txt(", "),
      numFigureOf(docs.docO, docs.pO, quoteO, 511111),
      txt(". Clauses: "),
      wbTextFigureOf(docs.docA, docs.pA, "AlphaSecretClause"),
      txt(", "),
      wbTextFigureOf(docs.docO, docs.pO, "OpenPublicClause"),
      txt("."),
    ),
    {
      type: CHART_NODE,
      attrs: {
        id: randomUUID(),
        kind: "bar",
        title: "Mixed Quarterly Series",
        drawn: null,
        source: { kind: "figures" },
        data: {
          labelHeading: "Quarter",
          series: ["Alpha", "Beta", "Open"],
          cutFrom: null,
          cutRows: [],
          rows: [
            {
              label: "Q1",
              values: [
                {
                  shown: "312345",
                  value: 312345,
                  unit: { kind: "plain" },
                  scale: 1,
                  citation: citeOf(docs.docA, docs.pA, quoteA),
                  from: { kind: "text", line: 0 },
                },
                {
                  shown: "423456",
                  value: 423456,
                  unit: { kind: "plain" },
                  scale: 1,
                  citation: citeOf(docs.docB, docs.pB, quoteB),
                  from: { kind: "text", line: 0 },
                },
                {
                  shown: "211111",
                  value: 211111,
                  unit: { kind: "plain" },
                  scale: 1,
                  citation: citeOf(docs.docO, docs.pO, quoteO),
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
      attrs: { id: tableAId, [ANALYSIS_TABLE_ATTRIBUTE]: bindingA },
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", content: [para(txt("Item"))] },
            { type: "tableHeader", content: [para(txt("SecretAlphaCol"))] },
          ],
        },
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [para(txt("Total"))] },
            { type: "tableCell", content: [para(txt("912345"))] },
          ],
        },
      ],
    },
    {
      type: CHART_NODE,
      attrs: {
        id: randomUUID(),
        kind: "bar",
        title: "Chart From Alpha Analysis",
        drawn: null,
        source: { kind: "table", blockId: tableAId },
        data: {
          labelHeading: "Item",
          series: ["SecretAlphaCol"],
          cutFrom: null,
          cutRows: [],
          rows: [
            {
              label: "Total",
              values: [
                {
                  shown: "912345",
                  value: 912345,
                  unit: { kind: "plain" },
                  scale: 1,
                  from: { kind: "cell", row: 1, column: 1 },
                },
              ],
            },
          ],
        },
      },
    },
    {
      type: "table",
      attrs: { id: tableOId, [ANALYSIS_TABLE_ATTRIBUTE]: bindingO },
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", content: [para(txt("Item"))] },
            { type: "tableHeader", content: [para(txt("OpenMetricCol"))] },
          ],
        },
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [para(txt("Total"))] },
            { type: "tableCell", content: [para(txt("611111"))] },
          ],
        },
      ],
    },
    {
      type: COMPARISON_TABLE_NODE,
      attrs: {
        id: randomUUID(),
        questions: [{ id: "q1", text: "Summary" }],
      },
      content: [
        {
          type: "comparisonRow",
          attrs: { documentId: docs.docA.id, documentName: docs.docA.name },
          content: [
            {
              type: "comparisonCell",
              attrs: { questionId: "q1", status: "done" },
              content: [
                para(txt("Walled row prose stays."), {
                  type: CITATION_NODE,
                  attrs: citeOf(docs.docA, docs.pA, quoteA),
                }),
              ],
            },
          ],
        },
        {
          type: "comparisonRow",
          attrs: { documentId: docs.docO.id, documentName: docs.docO.name },
          content: [
            {
              type: "comparisonCell",
              attrs: { questionId: "q1", status: "done" },
              content: [
                para(txt("Open row prose stays."), {
                  type: CITATION_NODE,
                  attrs: citeOf(docs.docO, docs.pO, quoteO),
                }),
              ],
            },
          ],
        },
      ],
    },
  ];

  const client = await connectToMind(core, mindId);
  client.doc.transact(() => installFigureRuns(client.doc, runs));
  writeMind(client, blocks);
  await client.settled();
}

describe("Use as a source and first-line names follow kept-inside Folders", () => {
  // protects=Use as a source on an open Note withholds walled chips, Comparison row names, chart values one by one, whole Analysis tables, charts drawn from walled Analysis tables, workbook text figures, and calculated numbers without naming the Folder while keeping open items and Note prose; fails_when=any walled value or Folder name leaks into the saved Markdown snapshot or an open item is dropped.
  test("open Note source copy withholds walled items like an AI copy without Folder names, while a Note inside its wall keeps its own", async () => {
    const w = await setupWorld();
    try {
      const noteOpen = await w.core.createMind({
        title: "Open Review",
        folderId: w.openFolder.id,
      });
      const noteA = await w.core.createMind({ title: "Alpha Review", folderId: w.wallA.id });
      await populateRichNote(w.core, noteOpen.id, w);
      await populateRichNote(w.core, noteA.id, w);

      await w.core.updateLibraryGroup(w.wallA.id, {
        name: w.wallA.name,
        description: "",
        keepInside: true,
      });
      await w.core.updateLibraryGroup(w.wallB.id, {
        name: w.wallB.name,
        description: "",
        keepInside: true,
      });

      const savedOpen = await w.core.saveMindAsSource(noteOpen.id);
      await waitForProcessing(w.core, [savedOpen.id]);
      const openText = await readFile(savedOpen.path, "utf8");

      // Nothing from wallA or wallB (nor their Folder names) leaks into the open copy.
      for (const secret of [
        "VaultAlphaName",
        "VaultBetaName",
        "SecretAlphaDoc",
        "SecretBetaDoc",
        "712,345",
        "823,456",
        "AlphaSecretClause",
        "312345",
        "423456",
        "SecretAlphaCol",
        "912345",
        "Chart From Alpha Analysis",
      ]) {
        expect(openText).not.toContain(secret);
      }
      // Label without Folder name is used, and open items + Note words + chart structure stay.
      expect(openText).toContain("Kept inside its Folder");
      expect(openText).toContain("User written overview stays intact.");
      expect(openText).toContain("PublicOpenDoc");
      expect(openText).toContain("511,111");
      expect(openText).toContain("OpenPublicClause");
      expect(openText).toContain("Mixed Quarterly Series");
      expect(openText).toContain("211111");
      expect(openText).toContain("OpenMetricCol");
      expect(openText).toContain("611111");
      expect(openText).not.toContain("Walled row prose stays.");
      expect(openText).toContain("Open row prose stays.");

      // Note inside wallA keeps its own wallA items, files inside wallA, and still withholds wallB.
      const savedA = await w.core.saveMindAsSource(noteA.id);
      await waitForProcessing(w.core, [savedA.id]);
      const aText = await readFile(savedA.path, "utf8");
      const lib = await w.core.getLibrary();
      expect(lib.assignments.find((a) => a.documentId === savedA.id)?.groupId).toBe(w.wallA.id);
      for (const own of [
        "SecretAlphaDoc",
        "712,345",
        "AlphaSecretClause",
        "312345",
        "SecretAlphaCol",
        "912345",
        "PublicOpenDoc",
      ]) {
        expect(aText).toContain(own);
      }
      for (const otherWall of ["VaultBetaName", "SecretBetaDoc", "823,456", "423456"]) {
        expect(aText).not.toContain(otherWall);
      }
    } finally {
      w.core.close();
    }
  });

  // protects=a source copy made before a wall turns on stays until Update, Update applies the wall, and Undo restores the earlier text verbatim; fails_when=switching on a wall mutates an existing snapshot early, Update fails to withhold, or Undo fails to restore.
  test("existing snapshot stays when wall turns on, Update withholds, and Undo restores previous text", async () => {
    const w = await setupWorld();
    try {
      const noteOpen = await w.core.createMind({
        title: "Open Snapshot",
        folderId: w.openFolder.id,
      });
      await populateRichNote(w.core, noteOpen.id, w);

      const saved = await w.core.saveMindAsSource(noteOpen.id);
      await waitForProcessing(w.core, [saved.id]);
      const beforeWall = await readFile(saved.path, "utf8");
      expect(beforeWall).toContain("SecretAlphaDoc");
      expect(beforeWall).toContain("712,345");

      // Turning the wall on does not rewrite the earlier snapshot.
      await w.core.updateLibraryGroup(w.wallA.id, {
        name: w.wallA.name,
        description: "",
        keepInside: true,
      });
      expect(await readFile(saved.path, "utf8")).toBe(beforeWall);

      // Update writes by the new rule.
      w.clock.advance(60_000);
      const updated = await w.core.updateMindSourceSnapshot(noteOpen.id);
      await waitForProcessing(w.core, [saved.id]);
      expect(updated.previousText).toBe(beforeWall);
      expect(updated.snapshotText).not.toContain("SecretAlphaDoc");
      expect(updated.snapshotText).not.toContain("712,345");
      expect(updated.snapshotText).toContain("Kept inside its Folder");

      // Undo of Update restores the earlier text back verbatim.
      await w.core.restoreMindSourceSnapshot(saved.id, {
        text: updated.previousText,
        snapshotAt: updated.previousSnapshotAt,
      });
      expect(await readFile(saved.path, "utf8")).toBe(beforeWall);
    } finally {
      w.core.close();
    }
  });

  // protects=a Note with nothing kept inside produces the exact same Use-as-a-source Markdown byte for byte whether or not an unrelated open Folder exists; fails_when=gating alters copy output when no wall applies.
  test("source copy with nothing kept inside is byte-for-byte identical", async () => {
    const run = async (withWallFolder: boolean) => {
      const w = await setupWorld();
      try {
        const note = await w.core.createMind({
          title: "Open Only",
          folderId: w.openFolder.id,
        });
        const quoteO = "PublicOpenText value 511111 on file.";
        const client = await connectToMind(w.core, note.id);
        writeMind(client, [
          para(txt("Open prose with "), chip(w.docO)),
          para(
            txt("Open metric "),
            numFigureOf(w.docO, w.pO, quoteO, 511111),
            txt(" and "),
            wbTextFigureOf(w.docO, w.pO, "OpenPublicClause"),
          ),
        ]);
        await client.settled();
        if (withWallFolder) {
          await w.core.updateLibraryGroup(w.wallA.id, {
            name: w.wallA.name,
            description: "",
            keepInside: true,
          });
        }
        const saved = await w.core.saveMindAsSource(note.id);
        return await readFile(saved.path, "utf8");
      } finally {
        w.core.close();
      }
    };
    const withoutWall = await run(false);
    const withUnrelatedWall = await run(true);
    expect(withUnrelatedWall).toBe(withoutWall);
  });

  // protects=an untitled Note's first line used by givenMindName (joined Transcripts, new Transcripts, and source copies) withholds walled chips and figures without naming the Folder, treats label-only lines as no name, preserves User-typed titles, and only updates earlier names when the Note's name next changes; fails_when=a walled name or Folder name leaks into a Transcript or source copy name.
  test("first-line naming gates joined Transcripts, new Transcripts, and source copies, and drops label-only lines", async () => {
    const w = await setupWorld();
    try {
      const quoteA = "SecretAlphaText value 712345 on file.";
      // 1. Voice memo created BEFORE wallA turns on keeps its earlier name when wallA flips on,
      //    then updates cleanly once its first line next changes.
      const memo = await w.core.recordMemo({ folderId: w.openFolder.id });
      w.hear(2000);
      await until(w.core, memo.id, (t) => t.lines >= 1);
      await w.core.stopMeeting(memo.id);
      const savedMemo = await until(w.core, memo.id, (t) => t.state === "saved");
      const memoDoc = await transcriptRead(
        w.core,
        w.dataDir,
        memo.id,
        savedMemo.documentId as string,
      );
      const memoClient = await connectToMind(w.core, memo.mindId);
      writeMind(memoClient, [
        {
          type: "heading",
          attrs: { id: randomUUID(), level: 1 },
          content: [txt("Memo "), chip(w.docA)],
        },
      ]);
      await memoClient.settled();
      const beforeWallName = (await w.core.listDocuments()).find((d) => d.id === memoDoc.id)?.name;
      expect(beforeWallName).toBe("Transcript · Memo SecretAlphaDoc");

      await w.core.updateLibraryGroup(w.wallA.id, {
        name: w.wallA.name,
        description: "",
        keepInside: true,
      });
      // Earlier name does not change just from switching on the wall.
      expect((await w.core.listDocuments()).find((d) => d.id === memoDoc.id)?.name).toBe(
        beforeWallName,
      );

      // Next change to the first line renames the joined Transcript with the label (no Folder name).
      writeMind(memoClient, [
        {
          type: "heading",
          attrs: { id: randomUUID(), level: 1 },
          content: [txt("Updated memo "), chip(w.docA)],
        },
      ]);
      await memoClient.settled();
      const renamedMemo = (await w.core.listDocuments()).find((d) => d.id === memoDoc.id)?.name;
      expect(renamedMemo).toBe("Transcript · Updated memo Kept inside its Folder");
      expect(renamedMemo).not.toContain("VaultAlphaName");
      expect(renamedMemo).not.toContain("SecretAlphaDoc");

      // Source copy of that same untitled Note uses the same gated name.
      const memoSource = await w.core.saveMindAsSource(memo.mindId);
      expect(memoSource.name).toBe("Updated memo Kept inside its Folder");

      // 2. First line holding ONLY withheld labels (chip or figure) counts as no name.
      writeMind(memoClient, [
        {
          type: "heading",
          attrs: { id: randomUUID(), level: 1 },
          content: [txt(" "), chip(w.docA), txt(", "), numFigureOf(w.docA, w.pA, quoteA, 712345)],
        },
      ]);
      await memoClient.settled();
      const labelOnlyTranscript = (await w.core.listDocuments()).find(
        (d) => d.id === memoDoc.id,
      )?.name;
      expect(labelOnlyTranscript).toBe("Transcript");

      const labelOnlyNote = await w.core.createMind({ folderId: w.openFolder.id });
      const labelClient = await connectToMind(w.core, labelOnlyNote.id);
      writeMind(labelClient, [para(numFigureOf(w.docA, w.pA, quoteA, 712345))]);
      await labelClient.settled();
      const labelOnlySource = await w.core.saveMindAsSource(labelOnlyNote.id);
      expect(labelOnlySource.name).toBe("Untitled");

      // 3. New voice memo recorded into an untitled open Note whose first line is only a walled figure
      //    gets the date fallback ("Transcript · Voice memo, ..."), never the walled figure or label.
      const memoInto = await w.core.recordMemo({ mindId: labelOnlyNote.id });
      w.hear(2000);
      await until(w.core, memoInto.id, (t) => t.lines >= 1);
      await w.core.stopMeeting(memoInto.id);
      const savedInto = await until(w.core, memoInto.id, (t) => t.state === "saved");
      const intoDoc = await transcriptRead(
        w.core,
        w.dataDir,
        memoInto.id,
        savedInto.documentId as string,
      );
      expect(intoDoc.name).toMatch(/^Transcript · Voice memo, /);
      expect(intoDoc.name).not.toContain("712,345");
      expect(intoDoc.name).not.toContain("Kept inside its Folder");

      // 4. A title the User typed themselves stays verbatim.
      await w.core.renameMind(memo.mindId, "My Typed Title");
      expect((await w.core.listDocuments()).find((d) => d.id === memoDoc.id)?.name).toBe(
        "Transcript · My Typed Title",
      );
      const updatedSource = await w.core.updateMindSourceSnapshot(memo.mindId);
      expect(updatedSource.document.name).toBe("My Typed Title");
    } finally {
      w.core.close();
    }
  });

  // protects=an untitled Note with nothing kept inside keeps the exact same givenMindName byte for byte across source copies and Transcript renames; fails_when=gating alters open first-line naming.
  test("first-line name with nothing kept inside is byte-for-byte identical", async () => {
    const run = async (withWallFolder: boolean) => {
      const w = await setupWorld();
      try {
        const quoteO = "PublicOpenText value 511111 on file.";
        if (withWallFolder) {
          await w.core.updateLibraryGroup(w.wallA.id, {
            name: w.wallA.name,
            description: "",
            keepInside: true,
          });
        }
        const memo = await w.core.recordMemo({ folderId: w.openFolder.id });
        w.hear(2000);
        await until(w.core, memo.id, (t) => t.lines >= 1);
        await w.core.stopMeeting(memo.id);
        const saved = await until(w.core, memo.id, (t) => t.state === "saved");
        const doc = await transcriptRead(w.core, w.dataDir, memo.id, saved.documentId as string);
        const client = await connectToMind(w.core, memo.mindId);
        writeMind(client, [
          {
            type: "heading",
            attrs: { id: randomUUID(), level: 1 },
            content: [
              txt("Open "),
              chip(w.docO),
              txt(" "),
              numFigureOf(w.docO, w.pO, quoteO, 511111),
            ],
          },
        ]);
        await client.settled();
        const transcriptName = (await w.core.listDocuments()).find((d) => d.id === doc.id)?.name;
        const source = await w.core.saveMindAsSource(memo.mindId);
        return { transcriptName, sourceName: source.name };
      } finally {
        w.core.close();
      }
    };
    const withoutWall = await run(false);
    const withUnrelatedWall = await run(true);
    expect(withUnrelatedWall).toEqual(withoutWall);
    expect(withUnrelatedWall.sourceName).toBe("Open PublicOpenDoc 511,111");
    expect(withUnrelatedWall.transcriptName).toBe("Transcript · Open PublicOpenDoc 511,111");
  });

  // protects=an earlier untitled Meeting's first-line title sent to the AI by prepareMeetingBrief uses givenMindName (falling back to Untitled when only withheld labels remain), while the brief's own screen (getMeetingBriefHistory) keeps the app's full title; fails_when=a kept-inside chip name, Folder name, or calculated figure from an earlier Meeting's first line reaches briefQuestionsPrompt.
  test("Meeting brief withholds kept-inside chips and figures from earlier untitled Meeting titles sent to the AI while keeping the screen history title", async () => {
    const origin = manualClock().now().getTime();
    const time = (minutes: number) => new Date(origin + minutes * 60_000).toISOString();
    const invite = (title: string, start: number): SystemCalendarEvent => ({
      calendarId: "work",
      id: title,
      externalId: title,
      occurrence: null,
      title,
      start: time(start),
      end: time(start + 20),
      status: "confirmed",
      allDay: false,
      organizer: null,
      attendees: [{ name: "Lee", email: "lee@example.test", self: false, status: "accepted" }],
      url: null,
      notes: null,
      location: null,
    });
    const events = [invite("Sync One", -60), invite("Sync Two", -30), invite("Sync Next", 30)];
    const system = createFakeSystemCalendar({
      access: "allowed",
      calendars: [{ id: "work", title: "Work", source: "Local", kind: "local" }],
      events,
    });
    let sentPacket = "";
    const models = scriptedModels(
      scriptedModel(() => ({ text: "" }), {
        generate(call) {
          if (!call.system.includes("Prepare three distinct")) return judgesNothing(call);
          sentPacket = call.prompt;
          return {
            text: JSON.stringify([
              { question: "First follow-up?", source: null, quote: null },
              { question: "Second follow-up?", source: null, quote: null },
              { question: "Third follow-up?", source: null, quote: null },
            ]),
          };
        },
      }),
    );
    const dataDir = await createTempDataFolder();
    const sourcesDir = await createSourceFolder();
    const { core, record } = await transcribingCore(dataDir, {
      systemCalendar: system,
      createChatModel: models.createChatModel,
    });
    try {
      const wallA = await core.createLibraryGroup({ name: "VaultAlphaName", description: "" });
      const pathA = await writeSourceFile(
        sourcesDir,
        "SecretAlphaDoc.md",
        "# Alpha\n\nSecretAlphaText value 712345 on file.\n",
      );
      const [docA] = (await addAndProcess(core, [pathA])) as [Document];
      await core.assignDocumentGroup(docA.id, wallA.id);
      const pA = (await core.searchPassages("SecretAlphaText", { documentIds: [docA.id] }))[0]
        ?.passageId as string;

      await core.connectCalendar("mac");
      const visible = await core.listCalendarEvents({
        from: events[0]?.start ?? "",
        to: events.at(-1)?.end ?? "",
      });
      const take = async (title: string) => {
        const event = visible.find((row) => row.title === title);
        if (!event) throw new Error(`Missing calendar event: ${title}`);
        return (await core.takeEventNotes(event.id)).mindId;
      };
      const earlierChipMind = await take("Sync One");
      const earlierFigMind = await take("Sync Two");
      const upcomingMind = await take("Sync Next");

      // Record both earlier Meetings while outside wallA, then make them untitled with
      // first lines holding a kept-inside chip (with text) and a kept-inside figure (alone).
      for (const mindId of [earlierChipMind, earlierFigMind]) {
        const meeting = await core.createMeeting({ mindId });
        await core.startMeeting({ meetingId: meeting.id });
        record(6_000);
        await until(core, meeting.id, (t) => t.lines >= 2);
        const { document } = await stoppedMeeting(core, dataDir, meeting.id);
        const [cue] = await savedCues(core, meeting.id);
        if (cue) await core.addMeetingTranscriptAction(meeting.id, document.id, cue);
      }

      const host = await core.saveChatProvider({
        kind: "anthropic",
        modelId: "claude-haiku-5-5",
        apiKey: "sk-test",
      });
      if (host.service) await core.allowDataFlow("chat", host.service.id);

      // Switch wallA ON before editing the earlier Meetings' untitled first lines.
      await core.updateLibraryGroup(wallA.id, {
        name: wallA.name,
        description: "",
        keepInside: true,
      });

      const quoteA = "SecretAlphaText value 712345 on file.";
      await core.renameMind(earlierChipMind, "");
      const chipClient = await connectToMind(core, earlierChipMind);
      writeMind(chipClient, [para(txt("Prefix "), chip(docA))]);
      await chipClient.settled();

      await core.renameMind(earlierFigMind, "");
      const figClient = await connectToMind(core, earlierFigMind);
      writeMind(figClient, [para(numFigureOf(docA, pA, quoteA, 712345))]);
      await figClient.settled();

      const prep = await core.getMeetingBriefPreparation(upcomingMind);
      if (!prep?.route) throw new Error("Expected Meeting brief route.");
      await core.prepareMeetingBrief(upcomingMind, prep.route.id);

      expect(sentPacket).not.toBe("");
      expect(sentPacket).not.toContain("SecretAlphaDoc");
      expect(sentPacket).not.toContain("VaultAlphaName");
      expect(sentPacket).not.toContain("712,345");
      const parsed = JSON.parse(sentPacket) as { sources: { title: string }[] };
      const titles = parsed.sources.map((s) => s.title);
      expect(titles).toContain("Prefix Kept inside its Folder");
      expect(titles).toContain("Untitled");

      // The brief's own screen keeps the app's full name as today.
      const history = await core.getMeetingBriefHistory(upcomingMind);
      const historyTitles = history.map((item) => item.title);
      expect(historyTitles).toContain("Prefix SecretAlphaDoc");
      expect(historyTitles).toContain("712,345");
    } finally {
      core.close();
    }
  });

  // protects=an Edit-with-AI reply in keepsLeftOut form that rightly omits an unchanged paragraph holding a withheld item's marker is accepted while keeping that paragraph intact, whereas rewriting that paragraph without its marker or omitting it when left-out paragraphs would be removed is still refused as not-placed; fails_when=a valid keepsLeftOut partial reply is refused as not-placed or a dropped withheld marker is accepted.
  test("Edit with AI accepts keepsLeftOut replies that omit an unchanged paragraph holding a withheld marker, and still refuses when it would be changed or removed", async () => {
    let nextReply = "";
    const models = scriptedModels(scriptedModel(() => ({ text: nextReply })));
    const dataDir = await createTempDataFolder();
    const sourcesDir = await createSourceFolder();
    const core = startCore(dataDir, { createChatModel: models.createChatModel });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const wallA = await core.createLibraryGroup({ name: "VaultAlphaName", description: "" });
      const openFolder = await core.createLibraryGroup({
        name: "OpenHarborFolder",
        description: "",
      });
      const pathA = await writeSourceFile(
        sourcesDir,
        "SecretAlphaDoc.md",
        "# Alpha\n\nSecretAlphaText value 712345 on file.\n",
      );
      const [docA] = (await addAndProcess(core, [pathA])) as [Document];
      await core.assignDocumentGroup(docA.id, wallA.id);

      const note = await core.createMind({ title: "Edit Note", folderId: openFolder.id });
      const p1Id = randomUUID();
      const p2Id = randomUUID();
      const client = await connectToMind(core, note.id);
      writeMind(client, [
        {
          type: "paragraph",
          attrs: { id: p1Id },
          content: [txt("First open paragraph to polish.")],
        },
        {
          type: "paragraph",
          attrs: { id: p2Id },
          content: [txt("Second paragraph references "), chip(docA), txt(".")],
        },
      ]);
      await client.settled();

      await core.updateLibraryGroup(wallA.id, {
        name: wallA.name,
        description: "",
        keepInside: true,
      });

      // 1. keepsLeftOut (instruction with requestId): reply updates ¶1 and rightly omits unchanged ¶2 ([=1]).
      nextReply = "¶1 First open paragraph, polished.";
      const kept = await core.editWithAi({
        ...wholeMind(client, note.id, "Polish the first paragraph."),
        requestId: randomUUID(),
      });
      expect(kept.kind).toBe("proposed");
      const textAfterKeep = client.blocks.toString();
      expect(textAfterKeep).toContain(", polished");
      expect(textAfterKeep).toContain("Second paragraph references");
      expect(textAfterKeep).toContain(docA.id);

      // Reset to clean state for refusal checks.
      writeMind(client, [
        {
          type: "paragraph",
          attrs: { id: p1Id },
          content: [txt("First open paragraph to polish.")],
        },
        {
          type: "paragraph",
          attrs: { id: p2Id },
          content: [txt("Second paragraph references "), chip(docA), txt(".")],
        },
      ]);
      await client.settled();

      // 2. keepsLeftOut: reply rewrites ¶2 and drops [=1] -> must still be refused as not-placed.
      nextReply = "¶1 First open paragraph, polished.\n¶2 Second paragraph rewritten without chip.";
      const droppedInChanged = await core.editWithAi({
        ...wholeMind(client, note.id, "Rewrite both paragraphs."),
        requestId: randomUUID(),
      });
      expect(droppedInChanged.kind).toBe("not-placed");

      // 3. Non-keepsLeftOut (improve, leftOut: "remove"): reply omits ¶2 (which would remove ¶2) -> refused as not-placed.
      nextReply = "First open paragraph, polished.";
      const omittedWouldRemove = await core.editWithAi({
        ...wholeMind(client, note.id, ""),
        action: "improve",
        requestId: randomUUID(),
      });
      expect(omittedWouldRemove.kind).toBe("not-placed");
    } finally {
      core.close();
    }
  });
});
