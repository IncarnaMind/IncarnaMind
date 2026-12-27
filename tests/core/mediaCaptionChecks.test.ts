/**
 * Typed plain-paragraph captions beside a table, chart, or picture state nothing across every
 * surface that lists sentences (Check button count, core Note check, Note check asked in words,
 * file check, and exported check record), in English and Chinese; sentences with another number,
 * claim sentences about a table, and orphan caption text not beside media are still checked.
 */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { everySentence, selectedSentences } from "../../src/core/answers/checks/sentences";
import { fileCheckLines } from "../../src/core/answers/checks/standing";
import {
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  IMAGE_NODE,
  MIND_CONTENT_FIELD,
  PICTURE_NODE,
} from "../../src/core/api";
import { readRecord } from "../../src/core/checkRecord/read";
import { translate } from "../../src/shared/i18n";
import { verificationOf } from "../../src/shared/verification";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { readNoteState } from "../../src/renderer/src/noteState";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note as paragraph, writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";
import { gradientPng } from "../helpers/png";
import {
  paragraph as docxParagraph,
  picture as docxPicture,
  table as docxTable,
  wordFile,
} from "../helpers/word";

const tableNode = (rows: readonly (readonly string[])[]): JSONContent => ({
  type: "table",
  content: rows.map((cells, rowIndex) => ({
    type: "tableRow",
    content: cells.map((value) => ({
      type: rowIndex === 0 ? "tableHeader" : "tableCell",
      content: [paragraph(value)],
    })),
  })),
});

const chartNode = (): JSONContent => ({
  type: CHART_NODE,
  attrs: {
    id: randomUUID(),
    kind: "bar",
    title: "Pier settlement",
    drawn: null,
    source: { kind: "figures" },
    data: {
      labelHeading: "Pier",
      series: ["Settlement (mm)"],
      rows: [
        {
          label: "BH-04",
          values: [
            {
              shown: "11.4 mm",
              value: 11.4,
              unit: null,
              scale: 1,
              citation: null,
              from: { kind: "text", line: 0 },
            },
          ],
        },
        {
          label: "BH-05",
          values: [
            {
              shown: "12.6 mm",
              value: 12.6,
              unit: null,
              scale: 1,
              citation: null,
              from: { kind: "text", line: 1 },
            },
          ],
        },
      ],
      cutFrom: null,
      cutRows: [],
    },
  },
});

const pictureNode = (): JSONContent => ({
  type: PICTURE_NODE,
  attrs: {
    src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    alt: "Site plan",
  },
});

const inlineImageParagraph = (): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [
    {
      type: IMAGE_NODE,
      attrs: {
        src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        alt: "Pier photo",
      },
    },
  ],
});

const CAPTION_CASES = [
  {
    lang: "en" as const,
    aboveTable: "Table 1 — Pier Settlement Readings",
    belowTable: "Table 2: Bearing Pressure Summary",
    aboveChart: "Chart 1 - Settlement Trend",
    belowPicture: "Figure 2: Site plan",
    belowInlineImage: "Figure 3. Pier elevation",
    withExtraNumber: "Table 3 — Revenue rose 20% in 2024",
    claimAboutTable: "Table 1 shows that settlement stopped",
    orphanCaption: "Table 4 — Orphan Caption Without Media",
    bodyClaim: "Allowable bearing pressure on weathered granite shall not exceed 450 kPa.",
    tableRows: [
      ["Location", "Settlement"],
      ["Pier north face", "11.4 mm"],
    ],
  },
  {
    lang: "zh-CN" as const,
    aboveTable: "表 1 桩基沉降读数",
    belowTable: "表 2：地基承载力汇总",
    aboveChart: "图 1 — 沉降趋势",
    belowPicture: "图 2：场地平面图",
    belowInlineImage: "图 3 桥墩立面图",
    withExtraNumber: "表 3 — 2024 年收入增长 20%",
    claimAboutTable: "表 1 显示沉降已停止",
    orphanCaption: "表 4 孤立标题没有图表",
    bodyClaim: "风化花岗岩允许承载力不应超过 450 千帕。",
    tableRows: [
      ["位置", "沉降量"],
      ["北侧桥墩", "11.4 毫米"],
    ],
  },
];

describe("typed media captions across check surfaces", () => {
  test.each(CAPTION_CASES)(
    "skips typed captions beside table/chart/picture and keeps real claims ($lang)",
    async (c) => {
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir);
      const sources = await createSourceFolder();
      const sourcePath = await writeSourceFile(sources, `source-${c.lang}.md`, `${c.bodyClaim}\n`);
      await addAndProcess(core, [sourcePath]);
      const mind = await core.createMind({ title: `Report ${c.lang}` });
      const client = await connectToMind(core, mind.id);

      writeMind(client, [
        paragraph(c.aboveTable),
        tableNode(c.tableRows),
        paragraph(c.belowTable),
        paragraph(c.bodyClaim),
        paragraph(c.aboveChart),
        chartNode(),
        paragraph(c.withExtraNumber),
        pictureNode(),
        paragraph(c.belowPicture),
        paragraph(c.claimAboutTable),
        inlineImageParagraph(),
        paragraph(c.belowInlineImage),
        paragraph(c.bodyClaim),
        paragraph(c.orphanCaption),
        paragraph(c.bodyClaim),
      ]);
      await client.settled();

      const [snapshot] = await core.readMindContents([mind.id]);
      if (!snapshot) throw new Error("Expected snapshot");
      const doc = new Y.Doc();
      Y.applyUpdate(doc, snapshot.state);
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);

      // 1. Core sentence listing (everySentence & selectedSentences).
      const listed = everySentence(blocks).map((each) => each.text);
      for (const caption of [
        c.aboveTable,
        c.belowTable,
        c.aboveChart,
        c.belowPicture,
        c.belowInlineImage,
      ]) {
        expect(listed).not.toContain(caption);
      }
      expect(listed).toContain(c.withExtraNumber);
      expect(listed).toContain(c.claimAboutTable);
      expect(listed).toContain(c.orphanCaption);

      // selectedSentences agrees when selecting the caption paragraphs themselves.
      const captionIds: string[] = [];
      for (const child of blocks.toArray()) {
        if (child instanceof Y.XmlElement && child.nodeName === "paragraph") {
          const text = child.toString();
          if (text.includes(c.aboveTable) || text.includes(c.belowPicture)) {
            const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
            if (typeof id === "string") captionIds.push(id);
          }
        }
      }
      expect(captionIds.length).toBe(2);
      const selected = selectedSentences(
        blocks,
        captionIds.map((blockId) => ({
          from: { blockId, offset: 0 },
          to: { blockId, offset: 999 },
        })),
      );
      expect(selected.ok).toBe(false);

      // 2. Check button's count (readNoteState / noteHealth).
      const reading = readNoteState({
        doc,
        documents: [],
        cellFigures: [],
        footing: [],
        keptCitationTexts: [],
        folderId: null,
      });
      const expectedCount = listed.length;
      expect(reading.health.checkable).toBe(expectedCount);

      // 3. Note check plan (planMindCheck counts the exact sentences to check).
      const planned = await core.planMindCheck(mind.id, "all", true);
      expect(planned.kind).toBe("ready");
      if (planned.kind === "ready") {
        expect(planned.sentences).toBe(expectedCount);
      }

      // 4. Exported check record (readRecord).
      const record = readRecord({
        fragment: blocks,
        language: c.lang,
        documents: [],
        kept: [],
        folderId: null,
        title: mind.title,
        t: (key, params) => translate(c.lang, key, params),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
      });
      expect(record.notChecked).toBe(expectedCount);

      // 5. File check (Word file checked via checkItem -> real file-check Y.Doc with verification).
      const docxPath = join(sources, `draft-${c.lang}.docx`);
      await writeFile(
        docxPath,
        wordFile({
          body: [
            docxParagraph(c.aboveTable),
            docxTable(c.tableRows.map((r) => [...r])),
            docxParagraph(c.withExtraNumber),
            docxParagraph(docxPicture("rIdImg1", "Site plan")),
            docxParagraph(c.belowPicture),
            docxParagraph(c.claimAboutTable),
            docxParagraph(c.bodyClaim),
          ].join(""),
          media: { rIdImg1: { name: "media/image1.png", data: gradientPng(16, 16) } },
        }),
      );
      await buildAgentShim();
      const { core: fileCore } = await startAgentsCore(
        scriptedModel(() => ({ text: "" })),
        {
          ownAi: {
            installed: async () => true,
            purge: async () => true,
            choosesModes: () => true,
            status: async () => ({ kind: "ready" }),
            run: async () => ({ kind: "finished", reply: "" }),
          },
        },
        { modelSetUp: false },
      );
      const addedFiles = await addAndProcess(fileCore, [sourcePath, docxPath]);
      const draftDoc = addedFiles.find((each) => each.name === `draft-${c.lang}`);
      if (!draftDoc) throw new Error("Expected draft docx document");
      const folder = await fileCore.createLibraryGroup({
        name: `Captions-${c.lang}`,
        description: "",
      });
      for (const each of addedFiles) await fileCore.assignDocumentGroup(each.id, folder.id);
      await fileCore.setAgentsEnabled(true);
      await fileCore.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });
      const started = await fileCore.checkItem({
        item: { kind: "file", documentId: draftDoc.id, contentHash: draftDoc.contentHash },
      });
      expect(started.kind).toBe("own-ai");
      const checkDoc = await fileCore.readCheckDoc({
        kind: "file",
        documentId: draftDoc.id,
        contentHash: draftDoc.contentHash,
      });
      if (!checkDoc) throw new Error("Expected file check doc");
      const fileYDoc = new Y.Doc();
      Y.applyUpdate(fileYDoc, checkDoc.state);
      const fileBlocks = fileYDoc.getXmlFragment(MIND_CONTENT_FIELD);
      const verification = verificationOf(fileYDoc);
      expect(verification).not.toBeNull();
      const fileLines = fileCheckLines(
        fileBlocks,
        verification as NonNullable<typeof verification>,
      ).map((each) => each.text);
      expect(fileLines).not.toContain(c.aboveTable);
      expect(fileLines).not.toContain(c.belowPicture);
      expect(fileLines).toContain(c.withExtraNumber);
      expect(fileLines).toContain(c.claimAboutTable);
      expect(fileLines).toContain(c.bodyClaim);

      const fileReading = readNoteState({
        doc: fileYDoc,
        documents: addedFiles,
        cellFigures: [],
        footing: [],
        keptCitationTexts: [],
        folderId: null,
      });
      expect(fileReading.health.checkable).toBe(fileLines.length);
    },
    30_000,
  );
});
