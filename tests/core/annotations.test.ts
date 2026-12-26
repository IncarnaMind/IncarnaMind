/**
 * A Document's highlights and notes (#327): the words the User marked, their
 * note, where in the Document they are (ADR-0011), search, Collect into a
 * Mind, a new version's re-anchoring, and a PDF's own annotations.
 */

import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { Core, Document } from "../../src/core";
import { reanchorSelections } from "../../src/core/answers/reanchorSelection";
import type { PageText } from "../../src/core/documents/passages";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  sha256,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { docxOf, xlsxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { tableLines } from "../helpers/picturedFiles";
import { pictureReader } from "../helpers/pictureReader";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

const MARKDOWN = `# Costs

## Contingency

A contingency of 4% is held for weather delays.

## Programme

The programme allows 18 months from notice to handover.
`;

const TEXT = `Spring tides come with the new moon.
Neap tides come a week later.
`;

async function addOne(core: Core, name: string, contents: string | Uint8Array) {
  const sources = await createSourceFolder();
  const [document] = await addAndProcess(core, [await writeSourceFile(sources, name, contents)]);
  return document as Document;
}

const markdownSelection = {
  unit: null,
  text: "A contingency of 4% is held for weather delays.",
};

describe("annotations", () => {
  test("a highlight keeps its quote, Location and a found check, and the counts know it", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);

    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
    });

    expect(annotation).toMatchObject({
      documentId: document.id,
      source: "user",
      colour: "yellow",
      quote: "A contingency of 4% is held for weather delays.",
      check: "found",
      missing: false,
      note: null,
    });
    expect(annotation.location).toMatchObject({ kind: "section", heading: "Contingency" });
    expect(await core.listAnnotations(document.id)).toMatchObject([{ id: annotation.id }]);
    expect(await core.annotationCounts()).toEqual({ [document.id]: 1 });
  });

  test("its note and colour are edited, and a delete is taken back", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);
    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
    });

    const noted = await core.updateAnnotation(annotation.id, {
      note: "Ask whether the 4% covers the roof.",
      colour: "green",
    });
    expect(noted).toMatchObject({
      note: "Ask whether the 4% covers the roof.",
      colour: "green",
    });
    const edited = await core.updateAnnotation(annotation.id, { note: "The roof is excluded." });
    expect(edited.note).toBe("The roof is excluded.");

    await core.deleteAnnotation(annotation.id);
    expect(await core.listAnnotations(document.id)).toEqual([]);
    expect(await core.annotationCounts()).toEqual({});

    await core.restoreAnnotation(annotation.id);
    expect(await core.listAnnotations(document.id)).toMatchObject([
      { id: annotation.id, note: "The roof is excluded.", colour: "green" },
    ]);
  });

  test("search finds a note's words and a highlight's words, in English and Chinese", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);
    const highlighted = await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
    });
    await core.updateAnnotation(highlighted.id, {
      note: "The roof is excluded, check the survey.",
    });

    const english = await core.searchAnnotations("survey");
    expect(english).toMatchObject([{ annotationId: highlighted.id, documentId: document.id }]);
    expect(english[0]?.highlights.length).toBeGreaterThan(0);
    expect((await core.searchAnnotations("contingency")).map((each) => each.annotationId)).toEqual([
      highlighted.id,
    ]);

    const chinese = await addOne(
      core,
      "预算.md",
      "# 预算\n\n应急费按 4% 预留，用于天气延误。\n\n其余费用见明细表。\n",
    );
    const chineseHighlight = await core.createAnnotation({
      documentId: chinese.id,
      parts: [{ unit: null, text: "应急费按 4% 预留，用于天气延误。" }],
      colour: "blue",
    });
    await core.updateAnnotation(chineseHighlight.id, { note: "问一下屋顶是否包含在内。" });

    const found = await core.searchAnnotations("屋顶");
    expect(found).toMatchObject([{ annotationId: chineseHighlight.id, documentId: chinese.id }]);
    expect(found[0]?.highlights.length).toBeGreaterThan(0);
    expect((await core.searchAnnotations("应急费")).map((each) => each.annotationId)).toEqual([
      chineseHighlight.id,
    ]);
  });

  test("a new version re-anchors a highlight by its quote, and one whose words are gone says so", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(sources, "Costs.md", MARKDOWN);
    const added = await addAndProcess(core, [path]);
    const document = added[0];
    if (!document) throw new Error("The Document wasn't added.");
    const kept = await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
    });
    const gone = await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: "The programme allows 18 months from notice to handover." }],
      colour: "pink",
    });

    const changed = `${MARKDOWN.replace("## Contingency", "## Weather").replace(
      "The programme allows 18 months from notice to handover.\n",
      "",
    )}\n`;
    await writeFile(path, changed);
    await core.reconcileDocuments();
    const [processed] = await waitForProcessing(core, [document.id]);
    expect(processed?.contentHash).toBe(sha256(changed));

    const listed = await core.listAnnotations(document.id);
    const moved = listed.find((each) => each.id === kept.id);
    expect(moved).toMatchObject({ missing: false, check: "found" });
    expect(moved?.location).toMatchObject({ kind: "section", heading: "Weather" });
    const lost = listed.find((each) => each.id === gone.id);
    expect(lost).toMatchObject({ missing: true, check: "not-found" });
    expect(lost?.quote).toBe("The programme allows 18 months from notice to handover.");

    // The words come back: a later version re-anchors it again.
    await writeFile(path, `${changed}\nThe programme allows 18 months from notice to handover.\n`);
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);
    expect(await core.listAnnotations(document.id)).toMatchObject(
      expect.arrayContaining([
        expect.objectContaining({ id: gone.id, missing: false, check: "found" }),
      ]),
    );
  });

  test("Collect groups a Document's highlights, a Folder's, and one colour's, in page order", async () => {
    const core = startCore(await createTempDataFolder());
    const folder = await core.createLibraryGroup({ name: "Tender", description: "" });
    const sources = await createSourceFolder();
    const added = await addAndProcess(core, [
      await writeSourceFile(sources, "Costs.md", MARKDOWN),
      await writeSourceFile(sources, "Tides.txt", TEXT),
    ]);
    const first = added[0];
    if (!first) throw new Error("The Documents weren't added.");
    await core.moveToFolder({ documentIds: added.map((each) => each.id), folderId: folder.id });

    const a = await core.createAnnotation({
      documentId: first.id,
      parts: [markdownSelection],
      colour: "yellow",
    });
    await core.deleteAnnotation(a.id);
    await core.restoreAnnotation(a.id);
    const documents = await core.listDocuments();
    const second = documents.find((each) => each.id !== first.id);
    if (!second) throw new Error("The second Document wasn't there.");
    const b = await core.createAnnotation({
      documentId: second.id,
      parts: [{ unit: null, text: "Neap tides come a week later." }],
      colour: "green",
    });

    const inFolder = await core.annotationsIn({ folderId: folder.id });
    expect(inFolder.map((group) => group.documentId).sort()).toEqual([first.id, second.id].sort());
    expect(inFolder.flatMap((group) => group.annotations.map((each) => each.id)).sort()).toEqual(
      [a.id, b.id].sort(),
    );

    const green = await core.annotationsIn({ colour: "green" });
    expect(green.flatMap((group) => group.annotations.map((each) => each.id))).toEqual([b.id]);
    expect(await core.annotationsIn({ documentId: first.id })).toMatchObject([
      { documentId: first.id, documentName: first.name },
    ]);
  });

  test("Collect returns a Document's highlights in page order, though they were made in another", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(
      core,
      "Two pages.pdf",
      buildPdf([{ lines: ["The first page's line."] }, { lines: ["The second page's line."] }]),
    );
    await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: 2, text: "The second page's line." }],
      colour: "yellow",
    });
    await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: 1, text: "The first page's line." }],
      colour: "yellow",
    });

    const groups = await core.annotationsIn({ documentId: document.id });
    expect(groups.map((group) => group.annotations.map((each) => each.quote))).toEqual([
      ["The first page's line.", "The second page's line."],
    ]);
  });

  test("a Document's highlights export to Markdown with their quote, note and Location", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);
    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
      note: "The roof is excluded.",
    });

    const saved = await core.saveAnnotationsExport(document.id);
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") return;
    expect(saved.file.name.endsWith(".md")).toBe(true);
    const { readFile } = await import("node:fs/promises");
    const markdown = await readFile(saved.file.path, "utf8");
    expect(markdown).toContain("A contingency of 4% is held for weather delays.");
    expect(markdown).toContain("The roof is excluded.");
    expect(markdown).toContain("§ Contingency");
    expect(markdown).toContain(annotation.quote);
  });

  // A real PDF, read by the real pdf.js as the built app reads one: the file's own highlight and note.
  test("a PDF's own highlights and notes are read, marked From the file", async () => {
    const core = startCore(await createTempDataFolder());
    const pdf = buildPdf(
      [
        {
          lines: ["Grocers studied across the eleven chains."],
          marks: [
            {
              subtype: "Highlight",
              rect: [72, 758, 300, 770],
              quadPoints: [72, 770, 300, 770, 72, 758, 300, 758],
              contents: "Compare with Table 3.",
              title: "Priya Raman",
              color: [1, 0.9, 0.2],
            },
            {
              subtype: "Text",
              rect: [320, 700, 340, 720],
              contents: "Check this figure.",
              title: "Priya Raman",
              color: [1, 1, 0],
            },
          ],
        },
        { lines: ["Pooling the cuts, the recovery peaks in the second quarter."] },
      ],
      {},
    );
    const document = await addOne(core, "Rate cuts.pdf", pdf);

    const annotations = await core.listAnnotations(document.id);
    expect(annotations).toHaveLength(2);
    const highlight = annotations.find((each) => each.quote !== "");
    expect(highlight).toMatchObject({
      source: "file",
      author: "Priya Raman",
      note: "Compare with Table 3.",
      pageFrom: 1,
      pageTo: 1,
      check: "found",
      missing: false,
    });
    expect(highlight?.quote).toContain("Grocers studied across the eleven chains.");
    const note = annotations.find((each) => each.quote === "");
    expect(note).toMatchObject({
      source: "file",
      note: "Check this figure.",
      check: "cant-check",
    });
  });

  test("a Word Document's highlight is cited to the section it sits under", async () => {
    const core = startCore(await createTempDataFolder());
    const docx = docxOf([
      { text: "2.1 Sensitivity", heading: 2 },
      { text: "A one point move in rates changes the margin by 0.4 points." },
      { text: "2.2 Scenario", heading: 2 },
      { text: "The downside case holds margins flat." },
    ]);
    const document = await addOne(core, "Margin.docx", docx);

    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: "A one point move in rates changes the margin by 0.4 points." }],
      colour: "purple",
    });
    expect(annotation).toMatchObject({ check: "found" });
    expect(annotation.location).toMatchObject({ kind: "section", heading: "2.1 Sensitivity" });
  });

  test("a saved web page's highlight is cited to its section and paragraph", async () => {
    const core = startCore(await createTempDataFolder());
    const article = readFileSync(new URL("../fixtures/web/article.html", import.meta.url), "utf8");
    const saved = await core.saveWebPage({
      address: "https://reader.example/tea",
      html: article,
    });
    if (saved.outcome !== "saved") throw new Error("The web page wasn't saved.");
    await waitForProcessing(core, [saved.document.id]);

    const annotation = await core.createAnnotation({
      documentId: saved.document.id,
      parts: [
        {
          unit: null,
          text: "In the early 17th century, a ship of the Dutch East India Company brought the first green tea leaves to Amsterdam from China.",
        },
      ],
      colour: "blue",
    });
    expect(annotation).toMatchObject({ check: "found" });
    expect(annotation.location).toMatchObject({ kind: "section", heading: "History" });
  });

  test("a plain text Document's highlight is cited to its lines", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Tides.txt", TEXT);
    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: "Neap tides come a week later." }],
      colour: "pink",
    });
    expect(annotation.location).toMatchObject({ kind: "lines" });
    expect(annotation).toMatchObject({ check: "found" });
  });

  test("each action works on every format, and its Location is that format's own", async () => {
    const fixtures: {
      name: string;
      add(core: Core): Promise<Document>;
      quote: string;
      location: Record<string, unknown>;
    }[] = [
      {
        name: "Markdown",
        add: (core) => addOne(core, "Costs.md", MARKDOWN),
        quote: "A contingency of 4% is held for weather delays.",
        location: { kind: "section", heading: "Contingency" },
      },
      {
        name: "plain text",
        add: (core) => addOne(core, "Tides.txt", TEXT),
        quote: "Neap tides come a week later.",
        location: { kind: "lines" },
      },
      {
        name: "Word",
        add: (core) =>
          addOne(
            core,
            "Margin.docx",
            docxOf([
              { text: "2.1 Sensitivity", heading: 2 },
              { text: "A one point move in rates changes the margin by 0.4 points." },
            ]),
          ),
        quote: "A one point move in rates changes the margin by 0.4 points.",
        location: { kind: "section", heading: "2.1 Sensitivity" },
      },
      {
        name: "PDF",
        add: (core) =>
          addOne(
            core,
            "Rate cuts.pdf",
            buildPdf([{ lines: ["Grocers studied across the eleven chains."] }]),
          ),
        quote: "Grocers studied across the eleven chains.",
        location: { kind: "page", from: 1, to: 1 },
      },
      {
        name: "web page",
        add: async (core) => {
          const article = readFileSync(
            new URL("../fixtures/web/article.html", import.meta.url),
            "utf8",
          );
          const saved = await core.saveWebPage({
            address: "https://reader.example/tea",
            html: article,
          });
          if (saved.outcome !== "saved") throw new Error("The web page wasn't saved.");
          await waitForProcessing(core, [saved.document.id]);
          return core.listDocuments().then((each) => {
            const document = each.find((one) => one.id === saved.document.id);
            if (!document) throw new Error("The web page isn't listed.");
            return document;
          });
        },
        quote:
          "In the early 17th century, a ship of the Dutch East India Company brought the first green tea leaves to Amsterdam from China.",
        location: { kind: "section", heading: "History" },
      },
    ];

    for (const fixture of fixtures) {
      const core = startCore(await createTempDataFolder());
      const document = await fixture.add(core);
      const created = await core.createAnnotation({
        documentId: document.id,
        parts: [{ unit: null, text: fixture.quote }],
        colour: "yellow",
      });
      expect(created.location, fixture.name).toMatchObject(fixture.location);
      expect(created.check, fixture.name).toBe("found");

      const noted = await core.updateAnnotation(created.id, {
        note: "Worth a second look.",
        colour: "blue",
      });
      expect(noted, fixture.name).toMatchObject({ note: "Worth a second look.", colour: "blue" });
      const edited = await core.updateAnnotation(created.id, { note: "A third look." });
      expect(edited.note, fixture.name).toBe("A third look.");
      expect((await core.searchAnnotations("third look")).map((each) => each.annotationId)).toEqual(
        [created.id],
      );

      await core.deleteAnnotation(created.id);
      expect(await core.listAnnotations(document.id), fixture.name).toEqual([]);
      await core.restoreAnnotation(created.id);
      expect(await core.listAnnotations(document.id), fixture.name).toMatchObject([
        { id: created.id, note: "A third look.", colour: "blue" },
      ]);
    }
  });

  test("a note too long is refused in the interface's words, and so is a highlight that is gone", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);
    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
    });
    await expect(
      core.updateAnnotation(annotation.id, { note: "x".repeat(20_001) }),
    ).rejects.toMatchObject({ wording: { key: "error.annotation.note.tooLong" } });
    await expect(core.updateAnnotation("not-a-highlight", { note: "x" })).rejects.toMatchObject({
      wording: { key: "error.annotation.notFound" },
    });
  });

  test("its Markdown export is in the interface's language", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);
    await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
      note: "屋顶不包含在内。",
    });
    await core.updateSettings({ user: { language: "zh-CN" } });
    const saved = await core.saveAnnotationsExport(document.id);
    if (saved.status !== "saved") throw new Error("The export wasn't saved.");
    const { readFile } = await import("node:fs/promises");
    const markdown = await readFile(saved.file.path, "utf8");
    expect(markdown).toContain("高亮和批注");
    expect(markdown).toContain("屋顶不包含在内。");
    expect(markdown).toContain("§ Contingency");
  });

  test("words the Document doesn't have where they were selected are refused", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);
    await expect(
      core.createAnnotation({
        documentId: document.id,
        parts: [{ unit: null, text: "This sentence is not in the file at all." }],
        colour: "yellow",
      }),
    ).rejects.toThrow(/highlight/i);
    expect(await core.listAnnotations(document.id)).toEqual([]);
  });

  test("a region drawn on a page is highlighted, with the words in it, and a new version keeps it", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(
      sources,
      "Notice.pdf",
      buildPdf([{ lines: ["The notice period is 18 months."] }]),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The Document wasn't added.");
    const area = { x: 0.1, y: 0.1, width: 0.6, height: 0.1 };
    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: 1, text: "The notice period is 18 months." }],
      area,
      unit: 1,
      colour: "blue",
    });

    expect(annotation).toMatchObject({
      quote: "The notice period is 18 months.",
      check: "found",
      missing: false,
    });
    expect(annotation.location).toMatchObject({ kind: "page", from: 1, area });
    expect(annotation.anchor).toMatchObject({ unit: 1, area });
    expect(await core.listAnnotations(document.id)).toMatchObject([
      { id: annotation.id, location: { area } },
    ]);

    // A new version of the file: its words are gone, so the region says so, as a highlight does.
    const changed = buildPdf([
      { lines: ["The notice period is 24 months."] },
      { lines: ["Signed at the works."] },
    ]);
    await writeFile(path, changed);
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);
    const [kept] = await core.listAnnotations(document.id);
    expect(kept).toMatchObject({
      id: annotation.id,
      missing: true,
      check: "not-found",
      pageFrom: 1,
    });
    expect(kept?.location).toMatchObject({ area });
  });

  test("a picture region whose page is gone says it is missing", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(
      sources,
      "Plate.pdf",
      buildPdf([{ lines: ["A diagram of the works."] }, { lines: ["A second plate."] }]),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The Document wasn't added.");
    const area = { x: 0.1, y: 0.1, width: 0.5, height: 0.5 };
    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [],
      area,
      unit: 2,
      colour: "purple",
    });
    expect(annotation).toMatchObject({ missing: false, pageFrom: 2 });
    await writeFile(path, buildPdf([{ lines: ["A diagram of the works."] }]));
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);
    const [kept] = await core.listAnnotations(document.id);
    expect(kept).toMatchObject({ id: annotation.id, missing: true });
  });

  test("a picture region on a page the Document doesn't have is refused", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(
      core,
      "Plate.pdf",
      buildPdf([{ lines: ["A diagram of the works."] }]),
    );
    await expect(
      core.createAnnotation({
        documentId: document.id,
        parts: [],
        area: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
        unit: 7,
        colour: "yellow",
      }),
    ).rejects.toMatchObject({ wording: { key: "error.annotation.refused" } });
    expect(await core.listAnnotations(document.id)).toEqual([]);
  });

  test("a region whose words aren't on its page is refused", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(
      core,
      "Notice.pdf",
      buildPdf([{ lines: ["The notice period is 18 months."] }]),
    );
    await expect(
      core.createAnnotation({
        documentId: document.id,
        parts: [{ unit: 1, text: "This sentence is not on the page at all." }],
        area: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
        unit: 1,
        colour: "yellow",
      }),
    ).rejects.toMatchObject({ wording: { key: "error.annotation.refused" } });
  });

  test("search leaves out a deleted Document's highlights", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);
    await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
      note: "The contingency question.",
    });
    expect(await core.searchAnnotations("contingency")).toHaveLength(1);
    await core.deleteDocument(document.id);
    expect(await core.searchAnnotations("contingency")).toEqual([]);
  });

  test("Delete permanently takes the words and the note with the Document", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(core, "Costs.md", MARKDOWN);
    await core.createAnnotation({
      documentId: document.id,
      parts: [markdownSelection],
      colour: "yellow",
      note: "Confidential roof figure.",
    });
    await core.deleteDocument(document.id);
    // Still in Recently deleted: its rows are still there, hidden by the Document.
    expect(await core.listAnnotations(document.id)).toHaveLength(1);
    await core.deletePermanently([{ kind: "document", id: document.id }]);
    expect(
      await core.listAnnotations(document.id),
      "the highlight, its words and its note go with the Document",
    ).toEqual([]);
    expect(
      await core.searchAnnotations("confidential"),
      "and its words leave the search index too",
    ).toEqual([]);
  });

  test("a region of a picture is stored without words, cited as a picture, and not missing", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(
      core,
      "Plate.pdf",
      buildPdf([{ lines: ["A diagram of the works."] }]),
    );
    const area = { x: 0.05, y: 0.05, width: 0.9, height: 0.6 };
    const annotation = await core.createAnnotation({
      documentId: document.id,
      parts: [],
      area,
      unit: 1,
      colour: "green",
    });
    expect(annotation).toMatchObject({
      quote: "",
      check: "cant-check",
      checkReason: "picture",
      missing: false,
    });
    expect(annotation.location).toMatchObject({ kind: "page", from: 1, area });
    expect(annotation.anchor).toMatchObject({ area, unit: 1 });
  });

  test("a re-anchored highlight keeps no Passage of the words a new version dropped", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const before = "# Costs\n\n## Contingency\n\nInsurance covered the roof repair.\n";
    const path = await writeSourceFile(sources, "Cover.md", before);
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The Document wasn't added.");
    const covered = await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: "covered" }],
      colour: "yellow",
    });
    expect(covered).toMatchObject({ check: "found" });
    expect(covered.passageId).not.toBeNull();

    await writeFile(path, "# Costs\n\n## Contingency\n\nInsurance excluded the roof repair.\n");
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);

    const [kept] = await core.listAnnotations(document.id);
    expect(kept).toMatchObject({
      id: covered.id,
      missing: true,
      check: "not-found",
      passageId: null,
    });
  });

  test("Collect re-anchors a highlight whose words are gone before it reads, with no list first", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(
      sources,
      "Cover.md",
      "# Costs\n\n## Contingency\n\nInsurance covered the roof repair.\n",
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The Document wasn't added.");
    const covered = await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: "covered" }],
      colour: "yellow",
    });

    await writeFile(path, "# Costs\n\n## Contingency\n\nInsurance excluded the roof repair.\n");
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);

    const groups = await core.annotationsIn({ documentId: document.id });
    const [first] = groups.flatMap((group) => group.annotations);
    expect(first).toMatchObject({
      id: covered.id,
      missing: true,
      check: "not-found",
      passageId: null,
    });
  });

  test("Search re-anchors a highlight whose words are gone before it reads, with no list first", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(
      sources,
      "Cover.md",
      "# Costs\n\n## Contingency\n\nInsurance covered the roof repair.\n",
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The Document wasn't added.");
    await core.createAnnotation({
      documentId: document.id,
      parts: [{ unit: null, text: "covered" }],
      colour: "yellow",
    });

    await writeFile(path, "# Costs\n\n## Contingency\n\nInsurance excluded the roof repair.\n");
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);

    const matches = await core.searchAnnotations("covered");
    expect(matches).toMatchObject([{ missing: true }]);
  });

  test("a PDF's own highlight over one line quotes that line alone", async () => {
    const core = startCore(await createTempDataFolder());
    const document = await addOne(
      core,
      "Lines.pdf",
      buildPdf([
        {
          lines: ["Line one has words.", "Line two has words.", "Line three has words."],
          marks: [
            {
              subtype: "Highlight",
              rect: [72, 744, 300, 756],
              quadPoints: [72, 756, 300, 756, 72, 744, 300, 744],
            },
            {
              subtype: "Highlight",
              rect: [72, 758, 300, 770],
              quadPoints: [72, 770, 300, 770, 72, 758, 300, 758],
            },
          ],
        },
      ]),
    );
    const quotes = (await core.listAnnotations(document.id))
      .filter((each) => each.quote !== "")
      .map((each) => each.quote)
      .sort();
    expect(quotes).toEqual(["Line one has words.", "Line two has words."]);
  });

  test("a PDF's own highlights survive a moved line and one the new version drops says so", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const quoted = {
      subtype: "Highlight" as const,
      rect: [72, 744, 300, 756] as const,
      quadPoints: [72, 756, 300, 756, 72, 744, 300, 744] as const,
      contents: "Compare with Table 3.",
      title: "Priya Raman",
    };
    const droppedMark = {
      subtype: "Highlight" as const,
      rect: [72, 758, 300, 770] as const,
      quadPoints: [72, 770, 300, 770, 72, 758, 300, 758] as const,
      title: "Priya Raman",
    };
    const path = await writeSourceFile(
      sources,
      "Survey.pdf",
      buildPdf([
        {
          lines: ["Alpha report cover.", "Highlighted words here."],
          marks: [droppedMark, quoted],
        },
      ]),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The Document wasn't added.");
    const before = await core.listAnnotations(document.id);
    const kept = before.find((each) => each.quote === "Highlighted words here.");
    const gone = before.find((each) => each.quote === "Alpha report cover.");
    if (!kept || !gone) throw new Error("The file's highlights weren't read.");
    expect(kept.note).toBe("Compare with Table 3.");

    const moved = {
      ...quoted,
      rect: [72, 730, 300, 742] as const,
      quadPoints: [72, 742, 300, 742, 72, 730, 300, 730] as const,
    };
    await writeFile(
      path,
      buildPdf([
        {
          lines: ["Added line above.", "Alpha report cover.", "Highlighted words here."],
          marks: [{ ...moved, contents: "Confidential rooftop figure." }],
        },
      ]),
    );
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);

    const after = await core.listAnnotations(document.id);
    expect(after.find((each) => each.id === kept.id)).toMatchObject({
      quote: "Highlighted words here.",
      note: "Confidential rooftop figure.",
      missing: false,
      check: "found",
    });
    expect(after.find((each) => each.id === gone.id)).toMatchObject({
      missing: true,
      check: "not-found",
      passageId: null,
    });
    expect(
      (await core.searchAnnotations("Confidential")).map((each) => each.annotationId),
    ).toContain(kept.id);

    // The User's own note stays theirs when the file's changes again.
    await core.updateAnnotation(kept.id, { note: "Mine" });
    await writeFile(
      path,
      buildPdf([
        {
          lines: ["Added line above.", "Alpha report cover.", "Highlighted words here."],
          marks: [{ ...moved, contents: "Compare with Table 5." }],
        },
      ]),
    );
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);
    expect(
      (await core.listAnnotations(document.id)).find((each) => each.id === kept.id),
    ).toMatchObject({ note: "Mine" });
  });

  test("a PDF's own highlights follow their pages through a cover, a removed page and an added one", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const mark = (contents: string) => ({
      subtype: "Highlight" as const,
      rect: [72, 758, 300, 770] as const,
      quadPoints: [72, 770, 300, 770, 72, 758, 300, 758] as const,
      contents,
      title: "Priya Raman",
    });
    const path = await writeSourceFile(
      sources,
      "Survey.pdf",
      buildPdf([
        { lines: ["Alpha page words.", "Alpha's second line."], marks: [mark("Alpha note.")] },
        { lines: ["Beta page words.", "Beta's second line."], marks: [mark("Beta note.")] },
      ]),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The Document wasn't added.");
    const before = await core.listAnnotations(document.id);
    const alpha = before.find((each) => each.quote === "Alpha page words.");
    const beta = before.find((each) => each.quote === "Beta page words.");
    if (!alpha || !beta) throw new Error("The file's highlights weren't read.");
    expect(alpha.note).toBe("Alpha note.");
    await core.updateAnnotation(beta.id, { note: "Mine about beta." });

    const reread = async (pages: Parameters<typeof buildPdf>[0]) => {
      await writeFile(path, buildPdf(pages));
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      return core.listAnnotations(document.id);
    };

    const covered = await reread([
      { lines: ["Cover page."] },
      { lines: ["Alpha page words.", "Alpha's second line."], marks: [mark("Alpha note.")] },
      { lines: ["Beta page words.", "Beta's second line."], marks: [mark("Beta note.")] },
    ]);
    expect(covered.find((each) => each.id === alpha.id)).toMatchObject({
      pageFrom: 2,
      note: "Alpha note.",
      missing: false,
    });
    expect(covered.find((each) => each.id === beta.id)).toMatchObject({
      pageFrom: 3,
      note: "Mine about beta.",
      missing: false,
    });

    const shortened = await reread([
      { lines: ["Alpha page words.", "Alpha's second line."], marks: [mark("Alpha note.")] },
      { lines: ["Beta page words.", "Beta's second line."], marks: [mark("Beta note.")] },
    ]);
    expect(shortened.find((each) => each.id === alpha.id)).toMatchObject({
      pageFrom: 1,
      note: "Alpha note.",
      missing: false,
    });
    expect(shortened.find((each) => each.id === beta.id)).toMatchObject({
      pageFrom: 2,
      note: "Mine about beta.",
      missing: false,
    });

    const inserted = await reread([
      { lines: ["Alpha page words.", "Alpha's second line."], marks: [mark("Alpha note.")] },
      { lines: ["Inserted page."] },
      { lines: ["Beta page words.", "Beta's second line."], marks: [mark("Beta note.")] },
    ]);
    expect(inserted.find((each) => each.id === alpha.id)).toMatchObject({
      pageFrom: 1,
      note: "Alpha note.",
      missing: false,
    });
    expect(inserted.find((each) => each.id === beta.id)).toMatchObject({
      pageFrom: 3,
      note: "Mine about beta.",
      missing: false,
    });
  });

  // protects=a User highlight on a PDF page follows its words when a cover page is inserted before it; fails_when=the highlight is marked missing instead of moving to the new page
  test("a User highlight on a PDF page survives a cover page being inserted before it", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createSourceFolder();
      const path = await writeSourceFile(
        sources,
        "Report.pdf",
        buildPdf([
          { lines: ["Executive summary for the harbour works."] },
          { lines: ["A contingency of 4% is held for weather delays."] },
        ]),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error("The Document wasn't added.");
      const highlight = await core.createAnnotation({
        documentId: document.id,
        parts: [
          {
            unit: 2,
            text: "A contingency of 4% is held for weather delays.",
            linesBefore: 0,
            linesAfter: 0,
          },
        ],
        colour: "yellow",
        note: "Check whether the roof is covered.",
      });
      expect(highlight).toMatchObject({ missing: false, check: "found", pageFrom: 2 });

      await writeFile(
        path,
        buildPdf([
          { lines: ["Cover page: Harbour Works 2026."] },
          { lines: ["Executive summary for the harbour works."] },
          { lines: ["A contingency of 4% is held for weather delays."] },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);

      const [after] = await core.listAnnotations(document.id);
      expect(after).toMatchObject({
        id: highlight.id,
        missing: false,
        check: "found",
        pageFrom: 3,
        colour: "yellow",
        note: "Check whether the roof is covered.",
      });
    } finally {
      core.close();
    }
  });

  // protects=a User highlight in a Markdown file follows its section when a new section is inserted above it; fails_when=the highlight is marked missing instead of moving to the new section
  test("a User highlight in a Markdown file survives a new section being inserted above it", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createSourceFolder();
      const before = [
        "# Costs",
        "",
        "## Contingency",
        "",
        "A contingency of 4% is held for weather delays.",
        "",
      ].join("\n");
      const path = await writeSourceFile(sources, "Costs.md", before);
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error("The Document wasn't added.");
      const { pages } = await core.readDocumentText(document.id);
      const unit = pages.find((each) => each.text.includes("contingency of 4%"))?.page ?? null;
      expect(unit).toBe(2);

      const highlight = await core.createAnnotation({
        documentId: document.id,
        parts: [
          {
            unit,
            text: "A contingency of 4% is held for weather delays.",
            before: "## Contingency\n\n",
            after: "\n",
          },
        ],
        colour: "yellow",
      });
      expect(highlight).toMatchObject({ missing: false, check: "found", pageFrom: 2 });

      const after = [
        "# Costs",
        "",
        "## Scope",
        "",
        "The works cover the northern berth.",
        "",
        "## Contingency",
        "",
        "A contingency of 4% is held for weather delays.",
        "",
      ].join("\n");
      await writeFile(path, after);
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);

      const [kept] = await core.listAnnotations(document.id);
      expect(kept).toMatchObject({
        id: highlight.id,
        missing: false,
        check: "found",
        pageFrom: 3,
      });
    } finally {
      core.close();
    }
  });

  // protects=a highlight follows added, removed, and moved pages, updates its stored anchor on move, and leaves citeSelection's strict unit check unchanged; fails_when=anchor keeps stale unit or citeSelection widens past its named unit
  test("a User highlight follows added, removed, and moved pages, updates its anchor, and leaves citeSelection strict", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createSourceFolder();
      const target = "The northern breakwater requires forty tonnes of armour rock.";
      const p1 = { lines: ["Summary of coastal defences."] };
      const p2 = { lines: [target] };
      const p3 = { lines: ["Hydrographic survey appendix."] };
      const coverA = { lines: ["Cover sheet A."] };
      const coverB = { lines: ["Cover sheet B."] };
      const path = await writeSourceFile(sources, "Defences.pdf", buildPdf([p1, p2, p3]));
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error("The Document wasn't added.");

      const highlight = await core.createAnnotation({
        documentId: document.id,
        parts: [{ unit: 2, text: target, linesBefore: 0, linesAfter: 0 }],
        colour: "green",
        note: "Confirm quarry delivery.",
      });
      expect(highlight).toMatchObject({ pageFrom: 2, missing: false });

      const rewrite = async (pages: Parameters<typeof buildPdf>[0]) => {
        await writeFile(path, buildPdf(pages));
        await core.reconcileDocuments();
        await waitForProcessing(core, [document.id]);
        return (await core.listAnnotations(document.id))[0];
      };

      // Added cover before: moves 2 -> 3 and updates stored anchor to unit 3.
      const movedOnce = await rewrite([coverA, p1, p2, p3]);
      expect(movedOnce).toMatchObject({
        id: highlight.id,
        missing: false,
        check: "found",
        pageFrom: 3,
        colour: "green",
        note: "Confirm quarry delivery.",
      });
      expect(movedOnce?.anchor?.parts[0]?.unit).toBe(3);

      // Second cover before: moves 3 -> 4 starting from updated anchor.
      const movedTwice = await rewrite([coverB, coverA, p1, p2, p3]);
      expect(movedTwice).toMatchObject({ id: highlight.id, missing: false, pageFrom: 4 });
      expect(movedTwice?.anchor?.parts[0]?.unit).toBe(4);

      // Removed two pages before: moves 4 -> 2.
      const movedBack = await rewrite([p1, p2, p3]);
      expect(movedBack).toMatchObject({ id: highlight.id, missing: false, pageFrom: 2 });
      expect(movedBack?.anchor?.parts[0]?.unit).toBe(2);

      // Moved page to end: moves 2 -> 4.
      const movedEnd = await rewrite([coverA, p1, p3, p2]);
      expect(movedEnd).toMatchObject({ id: highlight.id, missing: false, pageFrom: 4 });
      expect(movedEnd?.anchor?.parts[0]?.unit).toBe(4);

      // New selections / Citations stay strict on their named unit.
      const strict = await core.citeSelection({
        documentId: document.id,
        parts: [{ unit: 2, text: target }],
      });
      expect(strict).toMatchObject({ check: "not-found", checkReason: "quote-not-on-pages" });
    } finally {
      core.close();
    }
  });

  // protects=repeated words follow their surrounding lines over the old page number and only prefer the old page number when nothing tells the places apart; fails_when=a highlight lands on another page's copy of the same words
  test("repeated words follow surrounding text over the old page number, and prefer the old page only when indistinguishable", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createSourceFolder();
      const alpha = { lines: ["Alpha berth schedule", "Total: 500 GBP", "Signed by Alpha team."] };
      const beta = { lines: ["Beta berth schedule", "Total: 500 GBP", "Signed by Beta team."] };
      const path = await writeSourceFile(sources, "Totals.pdf", buildPdf([alpha, beta]));
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error("The Document wasn't added.");

      // Created without explicit before/after (as PdfView sends): core captures surrounding lines.
      const highlight = await core.createAnnotation({
        documentId: document.id,
        parts: [{ unit: 2, text: "Total: 500 GBP", linesBefore: 1, linesAfter: 1 }],
        colour: "blue",
        note: "Beta total",
      });
      expect(highlight).toMatchObject({ missing: false, pageFrom: 2 });

      // Cover inserted: old page 2 now holds Alpha's "Total: 500 GBP", Beta moved to page 3.
      await writeFile(path, buildPdf([{ lines: ["Cover page for totals."] }, alpha, beta]));
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      const [onBeta] = await core.listAnnotations(document.id);
      expect(onBeta).toMatchObject({
        id: highlight.id,
        missing: false,
        check: "found",
        pageFrom: 3,
        note: "Beta total",
      });

      // Line before edited while line after stays: still follows Beta to page 4.
      await writeFile(
        path,
        buildPdf([
          { lines: ["Cover A."] },
          { lines: ["Cover B."] },
          alpha,
          { lines: ["Revised berth schedule", "Total: 500 GBP", "Signed by Beta team."] },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      const [afterBeforeEdit] = await core.listAnnotations(document.id);
      expect(afterBeforeEdit).toMatchObject({ id: highlight.id, missing: false, pageFrom: 4 });

      // Bare duplicate pages with nothing to tell them apart: prefer old page when present, else not found.
      const bare = { lines: ["Total: 500 GBP"] };
      const barePath = await writeSourceFile(sources, "Bare.pdf", buildPdf([bare, bare]));
      const [bareDoc] = await addAndProcess(core, [barePath]);
      if (!bareDoc) throw new Error("Missing bare doc.");
      const bareHighlight = await core.createAnnotation({
        documentId: bareDoc.id,
        parts: [{ unit: 2, text: "Total: 500 GBP" }],
        colour: "yellow",
      });
      // Old page 2 still holds "Total: 500 GBP" -> prefers old page 2.
      await writeFile(barePath, buildPdf([{ lines: ["Cover."] }, bare, bare]));
      await core.reconcileDocuments();
      await waitForProcessing(core, [bareDoc.id]);
      const [preferredOld] = await core.listAnnotations(bareDoc.id);
      expect(preferredOld).toMatchObject({ id: bareHighlight.id, missing: false, pageFrom: 2 });

      // Two covers push both bare copies off page 2 -> nothing tells pages 3 and 4 apart -> not found.
      await writeFile(
        barePath,
        buildPdf([{ lines: ["Cover 1."] }, { lines: ["Cover 2."] }, bare, bare]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [bareDoc.id]);
      const [ambiguous] = await core.listAnnotations(bareDoc.id);
      expect(ambiguous).toMatchObject({ id: bareHighlight.id, missing: true, check: "not-found" });
      expect(ambiguous?.anchor?.parts[0]?.unit).toBe(2);
    } finally {
      core.close();
    }
  });

  // protects=a highlight across two pages moves with both pages and becomes missing if its first or last part is deleted; fails_when=a cross-page highlight splits, drops, or stays found after losing one half
  test("a cross-page highlight moves with both pages and is not found if either half is gone", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createSourceFolder();
      const firstHalf = "The dredge spoil shall be deposited beyond the outer marker";
      const secondHalf = "and surveyed within fourteen days of completion.";
      const path = await writeSourceFile(
        sources,
        "Span.pdf",
        buildPdf([{ lines: ["Intro page."] }, { lines: [firstHalf] }, { lines: [secondHalf] }]),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error("Missing span doc.");

      const span = await core.createAnnotation({
        documentId: document.id,
        parts: [
          { unit: 2, text: firstHalf },
          { unit: 3, text: secondHalf },
        ],
        colour: "pink",
        note: "Check survey window.",
      });
      expect(span).toMatchObject({ missing: false, pageFrom: 2, pageTo: 3 });

      // Cover inserted: both pages shift to 3-4.
      await writeFile(
        path,
        buildPdf([
          { lines: ["Cover."] },
          { lines: ["Intro page."] },
          { lines: [firstHalf] },
          { lines: [secondHalf] },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      const [moved] = await core.listAnnotations(document.id);
      expect(moved).toMatchObject({
        id: span.id,
        missing: false,
        check: "found",
        pageFrom: 3,
        pageTo: 4,
        note: "Check survey window.",
      });
      expect(moved?.anchor?.parts.map((each) => each.unit)).toEqual([3, 4]);

      // First half gone -> not found, anchor preserved at [3, 4].
      await writeFile(
        path,
        buildPdf([
          { lines: ["Cover."] },
          { lines: ["Intro page."] },
          { lines: ["Other text."] },
          { lines: [secondHalf] },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      const [lostFirst] = await core.listAnnotations(document.id);
      expect(lostFirst).toMatchObject({ id: span.id, missing: true, check: "not-found" });
      expect(lostFirst?.anchor?.parts.map((each) => each.unit)).toEqual([3, 4]);

      // Last half gone -> still not found.
      await writeFile(
        path,
        buildPdf([
          { lines: ["Cover."] },
          { lines: ["Intro page."] },
          { lines: [firstHalf] },
          { lines: ["Other end."] },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      const [lostLast] = await core.listAnnotations(document.id);
      expect(lostLast).toMatchObject({ id: span.id, missing: true, check: "not-found" });
    } finally {
      core.close();
    }
  });

  // protects=a cross-page highlight survives picture words read on the first page when a cover page is inserted; fails_when=matchesInSlice joins picture OCR between the two pages' own text and marks the highlight missing
  test("a cross-page highlight moves with its pages even when the first page has picture words", async () => {
    const dataDir = await createTempDataFolder();
    const { adapters } = pictureReader(tableLines([["Figure 1", "Harbour chart"]]));
    const core = startCore(dataDir, adapters);
    try {
      const sources = await createSourceFolder();
      const jpeg = readFileSync(join(__dirname, "../fixtures/scans/en-small.jpg"));
      const firstHalf = "The dredge spoil shall be deposited beyond the outer marker";
      const secondHalf = "and surveyed within fourteen days of completion.";
      const pictured = {
        lines: [firstHalf],
        scan: jpeg,
        scanAt: [384, 216, 72, 400] as [number, number, number, number],
      };
      const path = await writeSourceFile(
        sources,
        "PicturedSpan.pdf",
        buildPdf([{ lines: ["Intro page."] }, { lines: [firstHalf] }, { lines: [secondHalf] }]),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error("Missing pictured span doc.");

      const span = await core.createAnnotation({
        documentId: document.id,
        parts: [
          { unit: 2, text: firstHalf },
          { unit: 3, text: secondHalf },
        ],
        colour: "pink",
        note: "Across pictured page.",
      });
      expect(span).toMatchObject({ missing: false, pageFrom: 2, pageTo: 3 });

      await writeFile(
        path,
        buildPdf([
          { lines: ["Cover."] },
          { lines: ["Intro page."] },
          pictured,
          { lines: [secondHalf] },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      await vi.waitFor(
        () =>
          expect(
            queryDatabase<{ pictures_read: string | null }>(
              dataDir,
              "SELECT pictures_read FROM documents WHERE id = ?",
              [document.id],
            )[0]?.pictures_read,
          ).toContain("PP-OCR"),
        15_000,
      );

      const [moved] = await core.listAnnotations(document.id);
      expect(moved).toMatchObject({
        id: span.id,
        missing: false,
        check: "found",
        pageFrom: 3,
        pageTo: 4,
        note: "Across pictured page.",
      });
    } finally {
      core.close();
    }
  }, 30_000);

  // protects=a drawn region with words moves to the words' new page at the same area while a picture region without words stays on its page number; fails_when=a word region stays behind or loses its area, or a picture region shifts pages
  test("a drawn region with words follows them at the same place, while a picture region stays on its page", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createSourceFolder();
      const area = { x: 0.15, y: 0.25, width: 0.5, height: 0.12 };
      const path = await writeSourceFile(
        sources,
        "Regions.pdf",
        buildPdf([
          { lines: ["Overview page."] },
          { lines: ["The crane load limit is twenty-five tonnes."] },
        ]),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error("Missing regions doc.");

      const withWords = await core.createAnnotation({
        documentId: document.id,
        parts: [{ unit: 2, text: "The crane load limit is twenty-five tonnes." }],
        area,
        unit: 2,
        colour: "blue",
      });
      const pictureOnly = await core.createAnnotation({
        documentId: document.id,
        parts: [],
        area,
        unit: 2,
        colour: "purple",
      });

      await writeFile(
        path,
        buildPdf([
          { lines: ["Cover page."] },
          { lines: ["Overview page."] },
          { lines: ["The crane load limit is twenty-five tonnes."] },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);

      const after = await core.listAnnotations(document.id);
      const movedWords = after.find((each) => each.id === withWords.id);
      const keptPicture = after.find((each) => each.id === pictureOnly.id);
      expect(movedWords).toMatchObject({
        missing: false,
        check: "found",
        pageFrom: 3,
        pageTo: 3,
        location: { kind: "page", from: 3, to: 3, area },
      });
      expect(movedWords?.anchor).toMatchObject({ unit: 3, area });
      expect(movedWords?.anchor?.parts[0]?.unit).toBe(3);

      expect(keptPicture).toMatchObject({
        missing: false,
        check: "cant-check",
        checkReason: "picture",
        pageFrom: 2,
        location: { kind: "page", from: 2, to: 2, area },
      });
    } finally {
      core.close();
    }
  });

  // protects=highlights follow moved pages, sections, slides, and sheets across PDF, Markdown, Word, web, workbook, and deck in English and Chinese; fails_when=any format loses its highlight after content is inserted before it
  test("highlights follow moved pages, sections, slides and sheets across formats in English and Chinese", async () => {
    const slideOf = (lines: readonly string[]) => ({
      shapes: sp({
        id: 2,
        name: "Text",
        spPr: xfrm(914400, 914400, 7315200, 1828800),
        body: txBody(lines.map((l) => para(l)).join("")),
      }),
    });

    // 1. Chinese PDF pages (with repeated text disambiguated by surrounding Chinese lines)
    {
      const chinesePages: PageText[] = [
        { page: 1, kind: "page", text: "封面：二零二六年港务报告。" },
        { page: 2, kind: "page", text: "北区泊位\n应急准备金为百分之四。\n北区核对完毕。" },
        { page: 3, kind: "page", text: "南区泊位\n应急准备金为百分之四。\n南区核对完毕。" },
      ];
      const [moved] = reanchorSelections(
        {
          currentVersion: () => "v2",
          documentName: () => "港务报告.pdf",
          pageTexts: () => chinesePages,
          passagesCovering: () => [],
        },
        "doc-zh-pdf",
        "v2",
        [
          {
            quote: "应急准备金为百分之四。",
            anchor: {
              parts: [
                {
                  unit: 2,
                  text: "应急准备金为百分之四。",
                  before: "南区泊位\n",
                  after: "\n南区核对完毕。",
                },
              ],
            },
          },
        ],
      );
      expect(moved).toMatchObject({ check: "found", pageFrom: 3, pageTo: 3 });
      expect(moved?.anchor.parts[0]?.unit).toBe(3);
    }

    // 2. Chinese Markdown
    {
      const core = startCore(await createTempDataFolder());
      try {
        const sources = await createSourceFolder();
        const quote = "气候延误应急准备金按百分之四计提。";
        const path = await writeSourceFile(
          sources,
          "费用.md",
          `# 费用\n\n## 应急准备金\n\n${quote}\n`,
        );
        const [doc] = await addAndProcess(core, [path]);
        if (!doc) throw new Error("Missing zh Markdown.");
        const { pages } = await core.readDocumentText(doc.id);
        const unit = pages.find((each) => each.text.includes(quote))?.page ?? null;
        const created = await core.createAnnotation({
          documentId: doc.id,
          parts: [{ unit, text: quote, before: "## 应急准备金\n\n", after: "\n" }],
          colour: "green",
        });
        await writeFile(
          path,
          `# 费用\n\n## 工程范围\n\n涵盖北侧泊位与防波堤。\n\n## 应急准备金\n\n${quote}\n`,
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [doc.id]);
        const [after] = await core.listAnnotations(doc.id);
        expect(after).toMatchObject({ id: created.id, missing: false, pageFrom: (unit ?? 0) + 1 });
      } finally {
        core.close();
      }
    }

    // 3. Word (.docx) in English and Chinese
    for (const sample of [
      {
        name: "Terms.docx",
        intro: "1. Scope",
        introBody: "Works cover the eastern quay.",
        added: "1.1 Definitions",
        addedBody: "Defined terms follow the contract.",
        heading: "2. Contingency",
        quote: "A contingency of 4% is held for weather delays.",
      },
      {
        name: "条款.docx",
        intro: "一、范围",
        introBody: "工程涵盖东侧码头。",
        added: "一点一、定义",
        addedBody: "术语依合同约定解释。",
        heading: "二、应急准备",
        quote: "气候延误应急准备金为百分之四。",
      },
    ]) {
      const core = startCore(await createTempDataFolder());
      try {
        const sources = await createSourceFolder();
        const path = await writeSourceFile(
          sources,
          sample.name,
          docxOf([
            { text: sample.intro, heading: 1 },
            { text: sample.introBody },
            { text: sample.heading, heading: 1 },
            { text: sample.quote },
          ]),
        );
        const [doc] = await addAndProcess(core, [path]);
        if (!doc) throw new Error(`Missing ${sample.name}`);
        const { pages } = await core.readDocumentText(doc.id);
        const unit = pages.find((each) => each.text.includes(sample.quote))?.page ?? null;
        expect(unit).toBeGreaterThanOrEqual(2);
        const created = await core.createAnnotation({
          documentId: doc.id,
          parts: [{ unit, text: sample.quote }],
          colour: "blue",
        });
        await writeFile(
          path,
          docxOf([
            { text: sample.intro, heading: 1 },
            { text: sample.introBody },
            { text: sample.added, heading: 1 },
            { text: sample.addedBody },
            { text: sample.heading, heading: 1 },
            { text: sample.quote },
          ]),
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [doc.id]);
        const [after] = await core.listAnnotations(doc.id);
        expect(after, sample.name).toMatchObject({
          id: created.id,
          missing: false,
          check: "found",
          pageFrom: (unit ?? 0) + 1,
        });
      } finally {
        core.close();
      }
    }

    // 4. Web page in English and Chinese
    for (const sample of [
      {
        address: "https://reader.example/harbour-en",
        title: "Harbour Engineering Brief",
        intro:
          "<section><h2>Overview</h2><p>The municipal port authority commissioned a multi-year review of breakwater stability, berth depth, and crane capacity across every northern and southern quay to prepare for heavier seasonal traffic.</p></section>",
        heading: "Contingency",
        quote: "A contingency of 4% is held for severe winter storms across the harbour.",
        body: "Engineering inspectors review the reserve every quarter and report findings to the harbour board before dredging contracts are renewed for the coming year.",
        addedSection:
          "<section><h2>Background</h2><p>The harbour was expanded in 2024 with two new deepwater berths, upgraded mooring bollards, and reinforced concrete caissons designed to withstand fifty-year storm surges.</p></section>",
      },
      {
        address: "https://reader.example/harbour-zh",
        title: "港务工程简报",
        intro:
          "<section><h2>概述</h2><p>港务管理局针对南北两侧所有泊位开展了防波堤稳定性、航道水深与起重机荷载能力的年度专项评估，以应对冬季货运高峰期间持续增长的装卸需求。</p></section>",
        heading: "应急预案",
        quote: "港务工程针对冬季风暴预留了百分之四的专项应急资金以保障工期。",
        body: "工程监理团队每季度复核一次准备金余额，并在新一年度疏浚合同续签前向港务委员会提交详细核查报告与施工建议。",
        addedSection:
          "<section><h2>背景</h2><p>该港区于二零二四年扩建了两座深水泊位并更新了防波堤，同时增设了加强型系缆柱和防冲刷护坡结构，用于抵御五十年一遇的风暴潮冲击。</p></section>",
      },
    ]) {
      let currentHtml = `<html><head><title>${sample.title}</title></head><body><article><h1>${sample.title}</h1>${sample.intro}<section><h2>${sample.heading}</h2><p>${sample.quote} ${sample.body}</p></section></article></body></html>`;
      const core = startCore(await createTempDataFolder(), {
        webPages: {
          fetch: async () =>
            new Response(currentHtml, {
              status: 200,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            }),
        },
      });
      try {
        const saved = await core.saveWebPage({ address: sample.address });
        if (saved.outcome !== "saved")
          throw new Error(`Web page not saved: ${JSON.stringify(saved)}`);
        await waitForProcessing(core, [saved.document.id]);
        const { pages } = await core.readDocumentText(saved.document.id);
        const unit = pages.find((each) => each.text.includes(sample.quote))?.page ?? null;
        const created = await core.createAnnotation({
          documentId: saved.document.id,
          parts: [{ unit, text: sample.quote }],
          colour: "yellow",
        });
        currentHtml = `<html><head><title>${sample.title}</title></head><body><article><h1>${sample.title}</h1>${sample.intro}${sample.addedSection}<section><h2>${sample.heading}</h2><p>${sample.quote} ${sample.body}</p></section></article></body></html>`;
        const refreshed = await core.fetchWebPageAgain(saved.document.id);
        if (refreshed.outcome !== "saved") {
          throw new Error(`Web page not refreshed: ${JSON.stringify(refreshed)}`);
        }
        await waitForProcessing(core, [saved.document.id]);
        const [after] = await core.listAnnotations(saved.document.id);
        expect(after, sample.address).toMatchObject({
          id: created.id,
          missing: false,
          check: "found",
          pageFrom: (unit ?? 0) + 1,
        });
      } finally {
        core.close();
      }
    }

    // 5. Workbook (.xlsx) in English and Chinese (sheet inserted before)
    for (const sample of [
      {
        name: "Costs.xlsx",
        coverSheet: "Cover",
        sheet: "Budget",
        header: ["Item", "Amount"],
        row: ["Breakwater contingency", "42000"],
        quote: "Breakwater contingency",
      },
      {
        name: "预算.xlsx",
        coverSheet: "封面",
        sheet: "明细",
        header: ["项目", "金额"],
        row: ["防波堤应急款", "42000"],
        quote: "防波堤应急款",
      },
    ]) {
      const core = startCore(await createTempDataFolder());
      try {
        const sources = await createSourceFolder();
        const path = await writeSourceFile(
          sources,
          sample.name,
          xlsxOf([{ name: sample.sheet, rows: [sample.header, sample.row] }]),
        );
        const [doc] = await addAndProcess(core, [path]);
        if (!doc) throw new Error(`Missing ${sample.name}`);
        const { pages } = await core.readDocumentText(doc.id);
        const unit = pages.find((each) => each.text.includes(sample.quote))?.page ?? null;
        expect(unit).toBe(1);
        const created = await core.createAnnotation({
          documentId: doc.id,
          parts: [{ unit, text: sample.quote }],
          colour: "green",
        });
        await writeFile(
          path,
          xlsxOf([
            { name: sample.coverSheet, rows: [["Title", "2026"]] },
            { name: sample.sheet, rows: [sample.header, sample.row] },
          ]),
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [doc.id]);
        const [after] = await core.listAnnotations(doc.id);
        expect(after, sample.name).toMatchObject({
          id: created.id,
          missing: false,
          check: "found",
          pageFrom: 2,
        });
      } finally {
        core.close();
      }
    }

    // 6. Deck (.pptx) in English and Chinese (slide inserted before)
    for (const sample of [
      {
        name: "Briefing.pptx",
        cover: "Harbour Briefing 2026",
        slide1: "Executive overview",
        quote: "Weather reserve stands at four percent.",
      },
      {
        name: "汇报.pptx",
        cover: "二零二六年港务汇报",
        slide1: "总体概况",
        quote: "气候应急准备金为百分之四。",
      },
    ]) {
      const core = startCore(await createTempDataFolder());
      try {
        const sources = await createSourceFolder();
        const path = await writeSourceFile(
          sources,
          sample.name,
          pptxOf({ slides: [slideOf([sample.slide1]), slideOf([sample.quote])] }),
        );
        const [doc] = await addAndProcess(core, [path]);
        if (!doc) throw new Error(`Missing ${sample.name}`);
        const created = await core.createAnnotation({
          documentId: doc.id,
          parts: [{ unit: 2, text: sample.quote }],
          colour: "purple",
        });
        expect(created).toMatchObject({ missing: false, pageFrom: 2 });
        await writeFile(
          path,
          pptxOf({
            slides: [slideOf([sample.cover]), slideOf([sample.slide1]), slideOf([sample.quote])],
          }),
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [doc.id]);
        const [after] = await core.listAnnotations(doc.id);
        expect(after, sample.name).toMatchObject({
          id: created.id,
          missing: false,
          check: "found",
          pageFrom: 3,
        });
      } finally {
        core.close();
      }
    }
  }, 60_000);

  // protects=a short highlight with saved surroundings never jumps to an unrelated copy when its own words change or disappear, keeps its quote/note/page, and comes back when its words return; fails_when=a short quote jumps to another page's copy via a bare or scrap-context match
  test("a short highlight never jumps to an unrelated copy and returns when its words come back", async () => {
    const intro = { lines: ["Introduction to the lease."] };
    const rate = {
      lines: ["Charges", "The service charge rises by 5% each year.", "It is paid monthly."],
    };
    const discount = {
      lines: ["Payments", "Early payment earns a discount of 5% on the invoice.", "Ask the agent."],
    };
    const pdfCases = [
      {
        name: "figure changed, same elsewhere",
        before: [intro, rate, discount],
        after: [
          intro,
          {
            lines: ["Charges", "The service charge rises by 7% each year.", "It is paid monthly."],
          },
          discount,
        ],
        unit: 2,
        text: "5%",
        note: "Service charge cap",
      },
      {
        name: "page deleted, same elsewhere",
        before: [intro, rate, discount],
        after: [intro, discount],
        unit: 2,
        text: "5%",
        note: "Removed page",
      },
      {
        name: "name changed, same elsewhere",
        before: [
          intro,
          { lines: ["The tenant is Acme Ltd of Leeds."] },
          { lines: ["Notices go to Acme Ltd by post."] },
        ],
        after: [
          intro,
          { lines: ["The tenant is Brown Ltd of Leeds."] },
          { lines: ["Notices go to Acme Ltd by post."] },
        ],
        unit: 2,
        text: "Acme Ltd",
        note: "Tenant name",
      },
      {
        name: "row total changed, last year same",
        before: [{ lines: ["Rent 2025", "Total 1,200"] }, { lines: ["Rent 2026", "Total 1,200"] }],
        after: [{ lines: ["Rent 2025", "Total 1,200"] }, { lines: ["Rent 2026", "Total 1,300"] }],
        unit: 2,
        text: "Total 1,200",
        note: "2026 rent",
      },
      {
        name: "duration changed, notice same",
        before: [
          intro,
          { lines: ["The deposit is 3 months of rent."] },
          { lines: ["The notice is 3 months in writing."] },
        ],
        after: [
          intro,
          { lines: ["The deposit is 2 months of rent."] },
          { lines: ["The notice is 3 months in writing."] },
        ],
        unit: 2,
        text: "3 months",
        note: "Deposit term",
      },
      {
        name: "page-edge short quote changed, same short edge on another page",
        before: [intro, { lines: ["5% rent due."] }, { lines: ["5% rent due."] }],
        after: [intro, { lines: ["7% rent due."] }, { lines: ["5% rent due."] }],
        unit: 2,
        text: "5%",
        note: "Edge rate",
      },
    ];

    for (const item of pdfCases) {
      const core = startCore(await createTempDataFolder());
      try {
        const path = await writeSourceFile(
          await createSourceFolder(),
          "Lease.pdf",
          buildPdf(item.before),
        );
        const [doc] = await addAndProcess(core, [path]);
        if (!doc) throw new Error(`Missing doc for ${item.name}`);
        const made = await core.createAnnotation({
          documentId: doc.id,
          parts: [{ unit: item.unit, text: item.text }],
          colour: "yellow",
          note: item.note,
        });

        await writeFile(path, buildPdf(item.after));
        await core.reconcileDocuments();
        await waitForProcessing(core, [doc.id]);
        const [missing] = await core.listAnnotations(doc.id);
        expect(missing, item.name).toMatchObject({
          id: made.id,
          missing: true,
          check: "not-found",
          quote: item.text,
          note: item.note,
          pageFrom: item.unit,
        });

        await writeFile(path, buildPdf(item.before));
        await core.reconcileDocuments();
        await waitForProcessing(core, [doc.id]);
        const [back] = await core.listAnnotations(doc.id);
        expect(back, `${item.name} restored`).toMatchObject({
          id: made.id,
          missing: false,
          check: "found",
          quote: item.text,
          note: item.note,
          pageFrom: item.unit,
        });
      } finally {
        core.close();
      }
    }

    // Chinese short quote ("三个月" in 押金 vs 通知期)
    const zhCore = startCore(await createTempDataFolder());
    try {
      const before =
        "# 租约\n\n## 押金\n\n承租人须支付三个月租金作为履约押金。\n\n## 通知期\n\n提前解约须提前三个月书面通知。\n";
      const after =
        "# 租约\n\n## 押金\n\n承租人须支付两个月租金作为履约押金。\n\n## 通知期\n\n提前解约须提前三个月书面通知。\n";
      const path = await writeSourceFile(await createSourceFolder(), "租约.md", before);
      const [doc] = await addAndProcess(zhCore, [path]);
      if (!doc) throw new Error("Missing zh doc.");
      const { pages } = await zhCore.readDocumentText(doc.id);
      const depositUnit = pages.find((each) => each.text.includes("押金"))?.page ?? null;
      const made = await zhCore.createAnnotation({
        documentId: doc.id,
        parts: [
          {
            unit: depositUnit,
            text: "三个月",
            before: "承租人须支付",
            after: "租金作为履约押金。",
          },
        ],
        colour: "blue",
        note: "押金月数",
      });

      await writeFile(path, after);
      await zhCore.reconcileDocuments();
      await waitForProcessing(zhCore, [doc.id]);
      const [missing] = await zhCore.listAnnotations(doc.id);
      expect(missing).toMatchObject({
        id: made.id,
        missing: true,
        check: "not-found",
        quote: "三个月",
        note: "押金月数",
        pageFrom: depositUnit,
      });

      await writeFile(path, before);
      await zhCore.reconcileDocuments();
      await waitForProcessing(zhCore, [doc.id]);
      const [back] = await zhCore.listAnnotations(doc.id);
      expect(back).toMatchObject({
        id: made.id,
        missing: false,
        check: "found",
        pageFrom: depositUnit,
      });
    } finally {
      zhCore.close();
    }
  }, 60_000);

  // protects=a short highlight follows a cover page or one strong side (>=16 letters/digits, >=6 CJK), while a longer sentence still follows completely new neighbours; fails_when=a short quote fails to follow intact or strong-side context, or a longer sentence stops following new neighbours
  test("a short highlight follows intact or strong one-sided context, and a longer sentence follows new neighbours", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const sources = await createSourceFolder();
      const cover = { lines: ["Cover page."] };
      const intro = { lines: ["Introduction to the lease."] };
      const rate = {
        lines: [
          "Charges",
          "The service charge rises by 5% each year.",
          "It is paid monthly.",
          "Payment is due on the first day of each quarter.",
        ],
      };
      const discount = {
        lines: [
          "Payments",
          "Early payment earns a discount of 5% on the invoice.",
          "Ask the agent.",
        ],
      };
      const tenant = { lines: ["The tenant is Acme Ltd of Leeds."] };
      const path = await writeSourceFile(
        sources,
        "Follow.pdf",
        buildPdf([intro, rate, discount, tenant]),
      );
      const [doc] = await addAndProcess(core, [path]);
      if (!doc) throw new Error("Missing follow doc.");

      const short = await core.createAnnotation({
        documentId: doc.id,
        parts: [{ unit: 2, text: "5%" }],
        colour: "yellow",
        note: "Rate",
      });
      const weakShort = await core.createAnnotation({
        documentId: doc.id,
        parts: [{ unit: 4, text: "Acme Ltd" }],
        colour: "pink",
        note: "Tenant",
      });
      const long = await core.createAnnotation({
        documentId: doc.id,
        parts: [{ unit: 2, text: "Payment is due on the first day of each quarter." }],
        colour: "green",
        note: "Whole sentence",
      });

      // 1. Cover page inserted: short "5%" follows via both sides.
      await writeFile(path, buildPdf([cover, intro, rate, discount, tenant]));
      await core.reconcileDocuments();
      await waitForProcessing(core, [doc.id]);
      const afterCover = await core.listAnnotations(doc.id);
      expect(afterCover.find((each) => each.id === short.id)).toMatchObject({
        missing: false,
        check: "found",
        pageFrom: 3,
      });

      // 2. Short quote with one strong side (>=16 chars) still follows;
      //    short quote with only a weak side (<16 chars) ends missing;
      //    longer sentence follows completely new neighbours.
      await writeFile(
        path,
        buildPdf([
          cover,
          { lines: ["Cover 2."] },
          intro,
          { lines: ["Fees", "Annual adjustment is 5% each year.", "It is paid monthly."] },
          {
            lines: [
              "Revised heading",
              "Payment is due on the first day of each quarter.",
              "New closing line.",
            ],
          },
          discount,
          { lines: ["The landlord is Acme Ltd of Leeds."] },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [doc.id]);
      const afterEdit = await core.listAnnotations(doc.id);
      expect(afterEdit.find((each) => each.id === short.id)).toMatchObject({
        missing: false,
        check: "found",
        pageFrom: 4,
      });
      expect(afterEdit.find((each) => each.id === weakShort.id)).toMatchObject({
        missing: true,
        check: "not-found",
      });
      expect(afterEdit.find((each) => each.id === long.id)).toMatchObject({
        missing: false,
        check: "found",
        pageFrom: 5,
      });

      // 3. On its old page, a short quote survives a nearby edit via one matching side,
      //    but stays missing if neither side matches (twin on the same page).
      const fees = (rent: string, repairs: string) => ({
        lines: ["Fees 2026", `Rent ${rent}`, `Repairs ${repairs}`],
      });
      const samePagePath = await writeSourceFile(
        sources,
        "SamePage.pdf",
        buildPdf([intro, fees("1,200", "900"), { lines: ["The tenant is Acme Ltd of Leeds."] }]),
      );
      const [samePageDoc] = await addAndProcess(core, [samePagePath]);
      if (!samePageDoc) throw new Error("Missing same-page doc.");
      const rent = await core.createAnnotation({
        documentId: samePageDoc.id,
        parts: [{ unit: 2, text: "1,200" }],
        colour: "yellow",
      });
      const tenantName = await core.createAnnotation({
        documentId: samePageDoc.id,
        parts: [{ unit: 3, text: "Acme Ltd" }],
        colour: "blue",
      });
      for (const [rentVal, repairsVal, line, rentMissing] of [
        ["1,200", "950", "The tenant is Acme Ltd, a company in Leeds.", false],
        ["1,300", "1,200", "The occupier is Acme Ltd of Leeds.", true],
      ] as const) {
        await writeFile(
          samePagePath,
          buildPdf([intro, fees(rentVal, repairsVal), { lines: [line] }]),
        );
        await core.reconcileDocuments();
        await waitForProcessing(core, [samePageDoc.id]);
        const list = await core.listAnnotations(samePageDoc.id);
        expect(list.find((each) => each.id === rent.id)).toMatchObject({
          missing: rentMissing,
          pageFrom: 2,
        });
        expect(list.find((each) => each.id === tenantName.id)).toMatchObject({
          missing: false,
          check: "found",
          pageFrom: 3,
        });
      }
    } finally {
      core.close();
    }
  }, 60_000);
});
