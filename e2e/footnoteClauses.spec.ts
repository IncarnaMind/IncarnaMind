import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge, Document } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  blocksUpdate,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  type MindChild,
  mindNode,
  motionSettled,
  nameMind,
  newMind,
  openDocumentAt,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import { pdfText } from "./pdfText";

async function screenshot(target: Page | Locator, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await target.screenshot({ path: join(folder, `${name}.png`) });
}

const paragraph = (...children: MindChild[]) =>
  mindNode("paragraph", { id: randomUUID() }, children);

const footnoteNode = (body: string) =>
  mindNode("footnote", { id: randomUUID(), endnote: false }, [body]);

const bridge = (window: Page) => ({
  language: (language: "en" | "zh-CN") =>
    window.evaluate(
      (value) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          user: { language: value },
        }),
      language,
    ),
  documents: () =>
    window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    ),
  cite: (documentId: string, quote: string) =>
    window.evaluate(
      ([id, text]) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.citeSelection({
          documentId: id,
          parts: [{ text, unit: 1 }],
        }),
      [documentId, quote] as const,
    ),
  write: (mindId: string, update: Uint8Array) =>
    window.evaluate(
      ([id, bytes]) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
          id,
          new Uint8Array(bytes),
        ),
      [mindId, Array.from(update)] as const,
    ),
  exportPdf: async (mindId: string) =>
    new Uint8Array(
      await window.evaluate(async (id) => {
        const res = await (
          globalThis as unknown as { incarnamind: CoreBridge }
        ).incarnamind.exportMind(id, { format: "pdf" });
        return Array.from(res.data);
      }, mindId),
    ),
  exportDocx: async (mindId: string) =>
    new Uint8Array(
      await window.evaluate(async (id) => {
        const res = await (
          globalThis as unknown as { incarnamind: CoreBridge }
        ).incarnamind.exportMind(id, { format: "docx" });
        return Array.from(res.data);
      }, mindId),
    ),
});

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const CASES = [
  {
    lang: "en" as const,
    title: "NDA Key Clauses",
    pdfName: "Mutual NDA.pdf",
    pdfDocName: "Mutual NDA",
    pdfBytes: () =>
      buildPdf([
        {
          lines: [
            "MUTUAL NON-DISCLOSURE AGREEMENT",
            "1. Definitions. Confidential Information means all non-public technical and business records.",
            "2. Confidentiality. The receiving party shall hold all disclosed materials in strict confidence.",
            "3. Term. This agreement remains in force for three years from the effective date.",
          ],
        },
      ]),
    quotes: [
      "Confidential Information means all non-public technical and business records.",
      "The receiving party shall hold all disclosed materials in strict confidence.",
      "This agreement remains in force for three years from the effective date.",
    ],
    sentences: [
      "The agreement defines confidential information broadly ",
      "Each party must hold disclosed materials in strict confidence ",
      "The confidentiality obligations remain in force for three years ",
    ],
    userFootnote: "Reviewed against the final draft.",
    expectedRows: [
      "Mutual NDA, § 1. Definitions, p. 1",
      "Mutual NDA, § 2. Confidentiality, p. 1",
      "Mutual NDA, § 3. Term, p. 1",
    ],
    expectedCardPlace: "§ 2. Confidentiality, p. 1",
  },
  {
    lang: "zh-CN" as const,
    title: "保密协议要点",
    pdfName: "保密协议.pdf",
    pdfDocName: "保密协议",
    pdfBytes: () =>
      buildPdf([
        {
          chineseLines: [
            "双方保密协议",
            "第一条 保密范围",
            "保密信息包括双方披露的全部非公开技术与经营资料。",
            "第二条 保密义务",
            "接收方应当采取合理措施防止保密信息泄露给第三方。",
            "第三条 协议期限",
            "本协议自签署之日起生效，有效期为三年。",
          ],
        },
      ]),
    quotes: [
      "保密信息包括双方披露的全部非公开技术与经营资料。",
      "接收方应当采取合理措施防止保密信息泄露给第三方。",
      "本协议自签署之日起生效，有效期为三年。",
    ],
    sentences: [
      "协议将全部非公开技术与经营资料纳入保密范围",
      "接收方须采取合理措施防止信息外泄",
      "协议自签署之日起生效并持续三年",
    ],
    userFootnote: "已与法务定稿核对。",
    expectedRows: [
      "保密协议，第一条 保密范围，第 1 页",
      "保密协议，第二条 保密义务，第 1 页",
      "保密协议，第三条 协议期限，第 1 页",
    ],
    expectedCardPlace: "第二条 保密义务，第 1 页",
  },
] as const;

for (const c of CASES) {
  test(`three clauses on one PDF page appear as three footnotes in Note, Citation card and PDF (${c.lang})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1280, 860);
      await dismissChatSetup(window);
      if (c.lang !== "en") await bridge(window).language(c.lang);
      await newMind(window);
      await nameMind(window, c.title);
      const mindId = await window.getByTestId("mind-pane").getAttribute("data-mind-id");
      if (!mindId) throw new Error("No Mind is open.");

      const pdfPath = join(sources, c.pdfName);
      await writeFile(pdfPath, Buffer.from(c.pdfBytes()));
      await addDocuments(window, [pdfPath]);
      const docs = await bridge(window).documents();
      const doc = docs.find((d: Document) => d.name === c.pdfDocName);
      if (!doc) throw new Error(`Missing Document ${c.pdfDocName}`);

      const cited = await Promise.all(c.quotes.map((q) => bridge(window).cite(doc.id, q)));
      const [c0, c1, c2] = cited;
      if (!c0 || !c1 || !c2) throw new Error("Expected three cited selections");
      const citeNode = (res: (typeof cited)[number]) =>
        mindNode("citation", {
          passageId: res.passageId,
          documentId: doc.id,
          documentName: doc.name,
          contentHash: res.contentHash,
          pageFrom: res.pageFrom,
          pageTo: res.pageTo,
          location: res.location,
          quote: res.quote,
          check: res.check,
          checkReason: res.checkReason,
        });

      const update = blocksUpdate([
        paragraph(c.sentences[0], citeNode(c0), c.lang === "en" ? "." : "。"),
        paragraph(c.sentences[1], citeNode(c1), c.lang === "en" ? "." : "。"),
        paragraph(
          c.sentences[2],
          citeNode(c2),
          footnoteNode(c.userFootnote),
          c.lang === "en" ? "." : "。",
        ),
      ]);
      await bridge(window).write(mindId, update);

      // 1. Footnote area lists all three clauses from page 1 separately.
      const area = window.getByTestId("footnote-area");
      await expect(area).toBeVisible();
      const citationRows = area.getByTestId("footnote-row-citation");
      await expect(citationRows).toHaveCount(3);
      for (const [i, expectedRow] of c.expectedRows.entries()) {
        await expect(citationRows.nth(i)).toContainText(expectedRow);
      }
      await motionSettled(window);
      await screenshot(window, `${c.lang === "en" ? "en" : "zh"}-note-footnotes`);

      // 2. Citation card shows the clause and page.
      const secondChip = window.getByTestId("mind-editor").getByTestId("citation-chip").nth(1);
      await pointAndClick(window, secondChip);
      const card = window.getByTestId("citation-card");
      await expect(card).toBeVisible();
      await expect(card).toContainText(c.expectedCardPlace);
      await motionSettled(window);
      await screenshot(window, `${c.lang === "en" ? "en" : "zh"}-citation-card`);

      // 3. Exported PDF carries all three clause footnotes on its printed page.
      const exportedPdf = await bridge(window).exportPdf(mindId);
      const printed = (await pdfText(exportedPdf)).join(" ").replace(/\s+/g, " ");
      for (const expected of c.expectedRows) {
        expect(printed.replace(/\s+/g, "")).toContain(expected.replace(/\s+/g, ""));
      }

      if (process.env.INCARNAMIND_SCREENSHOTS) {
        const exportedPath = join(sources, `${c.title}.pdf`);
        await writeFile(exportedPath, Buffer.from(exportedPdf));
        await addDocuments(window, [exportedPath]);
        const updated = await bridge(window).documents();
        const exportedDoc = updated.find((d: Document) => d.name === c.title);
        if (exportedDoc) {
          await openDocumentAt(window, { documentId: exportedDoc.id });
          const viewer = window.getByTestId("viewer");
          await expect(viewer).toBeVisible();
          const canvas = viewer.locator("canvas").first();
          await expect(canvas).toBeVisible();
          await motionSettled(window);
          const dataUrl = await canvas.evaluate((el) =>
            (el as HTMLCanvasElement).toDataURL("image/png"),
          );
          const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64");
          await mkdir(process.env.INCARNAMIND_SCREENSHOTS, { recursive: true });
          await writeFile(
            join(
              process.env.INCARNAMIND_SCREENSHOTS,
              `${c.lang === "en" ? "en" : "zh"}-exported-pdf.png`,
            ),
            png,
          );
        }
      }
    } finally {
      await app.close();
    }
  });
}
