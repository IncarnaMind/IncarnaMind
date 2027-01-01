import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { createElement, nodeOf } from "../../src/core/answers/blocks";
import { type CoreBridge, MIND_CONTENT_FIELD, PROPOSAL_ATTRIBUTE } from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { buildPdf } from "../../tests/helpers/pdf";
import { paragraph, wordFile } from "../../tests/helpers/word";
import { addDocuments, expectReadyDocuments, frontMind, mindNode } from "../app";
import { keyFixture } from "./editorKeyFixture";

export async function stateOf(window: Page, id: string): Promise<Y.Doc> {
  const state = await window.evaluate(async (mindId) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const opened = await core.openMind(mindId);
    await core.closeMind(mindId);
    return Array.from(opened.state);
  }, id);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(state));
  return doc;
}

export const contentOf = (doc: Y.Doc) =>
  yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(MIND_CONTENT_FIELD));

export async function readContent(window: Page, id: string) {
  const doc = await stateOf(window, id);
  try {
    return contentOf(doc);
  } finally {
    doc.destroy();
  }
}

export async function reset(
  window: Page,
  id: string,
  original: Y.Doc,
  editorBefore: unknown,
): Promise<void> {
  const doc = await stateOf(window, id);
  const vector = Y.encodeStateVector(doc);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const oldBlocks = original.getXmlFragment(MIND_CONTENT_FIELD).toArray();
  const currentContent = (contentOf(doc) as { content?: unknown[] }).content ?? [];
  const oldContent = (contentOf(original) as { content?: unknown[] }).content ?? [];
  let start = 0;
  let currentEnd = blocks.length;
  let oldEnd = oldBlocks.length;
  if (currentContent.length === blocks.length && oldContent.length === oldBlocks.length) {
    while (
      start < currentEnd &&
      start < oldEnd &&
      JSON.stringify(currentContent[start]) === JSON.stringify(oldContent[start])
    )
      start++;
    while (
      currentEnd > start &&
      oldEnd > start &&
      JSON.stringify(currentContent[currentEnd - 1]) === JSON.stringify(oldContent[oldEnd - 1])
    ) {
      currentEnd--;
      oldEnd--;
    }
  }
  if (currentEnd > start) blocks.delete(start, currentEnd - start);
  const restored = oldBlocks.slice(start, oldEnd).map((node) => {
    if (node instanceof Y.XmlHook) throw new Error("The Note contains an XML hook.");
    return node.clone();
  });
  if (restored.length > 0) blocks.insert(start, restored);
  const update = Array.from(Y.encodeStateAsUpdate(doc, vector));
  doc.destroy();
  await window.evaluate(
    async ({ mindId, bytes }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.applyMindUpdate(mindId, new Uint8Array(bytes));
    },
    { mindId: id, bytes: update },
  );
  const expected = contentOf(original);
  await expect.poll(() => readContent(window, id)).toEqual(expected);
  await expect
    .poll(() =>
      frontMind(window)
        .getByTestId("mind-editor")
        .evaluate((dom) => (dom as unknown as { editor: Editor }).editor.getJSON()),
    )
    .toEqual(editorBefore);
}

export async function seedKeyNote(
  window: Page,
  sources: string,
  compositionPieces = false,
): Promise<string> {
  const pdf = join(sources, "Tides.pdf");
  const word = join(sources, "Kept.docx");
  const quote = "The tide is 3.";
  await writeFile(pdf, buildPdf([{ lines: [quote] }]));
  await writeFile(
    word,
    wordFile({
      body: `<w:sdt><w:sdtPr><w:alias w:val="Kept"/><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>${paragraph("Word paragraph kept as it is.")}</w:sdtContent></w:sdt>`,
    }),
  );
  await addDocuments(window, [pdf]);
  await expectReadyDocuments(window, 1);
  const created = await window.evaluate(
    async ({ file, wanted }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const document = (await core.listDocuments()).find((item) => item.path.endsWith("Tides.pdf"));
      if (!document) throw new Error("The fixture Document is missing.");
      const citation = {
        ...(await core.citeSelection({
          documentId: document.id,
          parts: [{ unit: 1, text: wanted }],
        })),
        documentId: document.id,
        documentName: document.name,
      };
      const imported = await core.importWordFile({ path: file, origin: "own" });
      if (!imported.ok) throw new Error(`The fixture Word file was refused: ${imported.refusal}`);
      return { mindId: imported.mind.id, documentId: document.id, citation };
    },
    { file: word, wanted: quote },
  );
  expect(created.citation.check).toBe("found");
  await expect
    .poll(async () => JSON.stringify(await readContent(window, created.mindId)), {
      timeout: 30_000,
    })
    .toContain('"type":"wordBlock"');
  const doc = await stateOf(window, created.mindId);
  const vector = Y.encodeStateVector(doc);
  const fixture = new Y.Doc();
  fixture.getXmlFragment(MIND_CONTENT_FIELD).push(keyFixture(created.citation, created.documentId));
  if (compositionPieces) {
    const figureLine = fixture
      .getXmlFragment(MIND_CONTENT_FIELD)
      .toArray()
      .find((node) => node instanceof Y.XmlElement && node.getAttribute("id") === "figure");
    if (!(figureLine instanceof Y.XmlElement)) throw new Error("The figure line is missing.");
    const figure = figureLine
      .toArray()
      .find((node) => node instanceof Y.XmlElement && node.nodeName === "calculatedFigure");
    if (!(figure instanceof Y.XmlElement)) throw new Error("The figure is missing.");
    const pendingFigure = figure.clone();
    pendingFigure.setAttribute("id", "figure-pending");
    fixture.getXmlFragment(MIND_CONTENT_FIELD).push([
      mindNode("blockMath", { id: "math-block", latex: "a+b" }),
      mindNode("tableOfContents", { id: "contents" }),
      mindNode("paragraph", { id: "double-chips" }, [
        "Pair ",
        mindNode("documentChip", { documentId: created.documentId, name: "Tides" }),
        mindNode("documentChip", { documentId: created.documentId, name: "Tides" }),
        " end.",
      ]),
      mindNode(
        "paragraph",
        {
          id: "figure-pending-line",
          [PROPOSAL_ATTRIBUTE]: blockProposal(
            { id: "figure-pending-change", request: "request-figure" },
            "insert",
            "",
          ),
        },
        ["Pending figure ", pendingFigure, " after."],
      ),
      mindNode("paragraph", { id: "tail-one" }, ["Tail one."]),
      mindNode("paragraph", { id: "tail-two" }, ["Tail two."]),
    ]);
  }
  const blocks = fixture
    .getXmlFragment(MIND_CONTENT_FIELD)
    .toArray()
    .map((node) => {
      if (!(node instanceof Y.XmlElement)) throw new Error("A fixture Block is not an element.");
      return createElement(nodeOf(node));
    });
  if (compositionPieces)
    doc.getXmlFragment(MIND_CONTENT_FIELD).insert(
      0,
      Array.from({ length: 5 }, (_, index) =>
        mindNode("paragraph", { id: `guard-${index}` }, [`Guard ${index}.`]),
      ),
    );
  doc.getXmlFragment(MIND_CONTENT_FIELD).push(blocks);
  fixture.destroy();
  const update = Array.from(Y.encodeStateAsUpdate(doc, vector));
  doc.destroy();
  await window.evaluate(
    async ({ id, bytes }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.applyMindUpdate(id, new Uint8Array(bytes));
    },
    { id: created.mindId, bytes: update },
  );
  return created.mindId;
}
