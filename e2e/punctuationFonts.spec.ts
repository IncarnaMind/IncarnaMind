import { randomUUID } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import JSZip from "jszip";
import type { ClaimCheckAttributes, CoreBridge } from "../src/core/api";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  nameMind,
  newMind,
  openSavedPage,
  removeDataFolder,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
} from "./app";
import { pdfText } from "./pdfText";

const EN_LINE = "The author’s “quote” — wait… isn’t it ‘clear’?";
const ZH_LINE = "“人工核对”是本人在 IncarnaMind 中标记的核对——见‘附注’……";
const MIXED_LINE = "The author’s “quote” — 与“中文引文”……以及 don’t count it.";

async function measureGlyphWidths(
  page: Page,
  stacks: Record<string, string>,
): Promise<Record<string, Record<string, Record<string, number>>>> {
  return page.evaluate((families) => {
    const chars = ["’", "‘", "“", "”", "…", "—", "a", "中"];
    const out: Record<string, Record<string, Record<string, number>>> = {};
    const host = document.createElement("div");
    host.style.position = "fixed";
    host.style.left = "-9999px";
    host.style.top = "0";
    host.style.fontSize = "40px";
    host.style.lineHeight = "1";
    document.body.append(host);
    for (const lang of ["en", "zh-CN"]) {
      out[lang] = {};
      for (const [label, family] of Object.entries(families)) {
        const row = document.createElement("div");
        row.lang = lang;
        row.style.fontFamily = family;
        host.append(row);
        const widths: Record<string, number> = {};
        for (const ch of chars) {
          const span = document.createElement("span");
          span.textContent = ch;
          row.append(span);
          const rect = span.getBoundingClientRect();
          widths[ch] = Number((rect.width / 40).toFixed(3));
        }
        out[lang][label] = widths;
      }
    }
    host.remove();
    return out;
  }, stacks);
}

// protects=English punctuation stays proportional Latin and Chinese punctuation takes the Chinese font across the UI, Check record PDF (inside and outside the app), Note PDF, HTML export and Word export on Linux, Windows and macOS; fails_when=a CJK font precedes the system Latin font or shared marks in mixed paragraphs aren't split by script
test("English and Chinese punctuation take their own fonts across UI, check record, PDF, HTML, and Word", async () => {
  test.setTimeout(180_000);
  const testInfo = test.info();
  const dataDir = await createDataFolder();
  const sources = await realpath(await createDataFolder());
  const outDir = await realpath(await createDataFolder());

  const sourcePath = join(sources, "Report.txt");
  await writeFile(
    sourcePath,
    "The author’s “quote” was verified.\n“人工核对”确认了这份报告。\n",
    "utf8",
  );

  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 860);
    await dismissChatSetup(window);
    await setOutputLocation(window, outDir);

    const uiWidths = await measureGlyphWidths(window, {
      "var(--font-sans)": "var(--font-sans)",
      "var(--font-serif)": "var(--font-serif)",
    });
    // English apostrophe and quotes in --font-sans and --font-serif must be proportional Latin, never full-width CJK (~1.0em).
    for (const lang of ["en", "zh-CN"] as const) {
      expect(uiWidths[lang]?.["var(--font-sans)"]?.["’"]).toBeLessThan(0.55);
      expect(uiWidths[lang]?.["var(--font-sans)"]?.["”"]).toBeLessThan(0.75);
      expect(uiWidths[lang]?.["var(--font-serif)"]?.["’"]).toBeLessThan(0.55);
      expect(uiWidths[lang]?.["var(--font-serif)"]?.["”"]).toBeLessThan(0.75);
    }

    await addDocuments(window, [sourcePath]);
    await expectReadyDocuments(window, 1);
    const docs = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );
    const sourceDoc = docs[0];
    if (!sourceDoc) throw new Error("Source doc missing");

    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      const mindTitle = language === "en" ? "Punctuation audit" : "标点字体测试";
      await newMind(window);
      await nameMind(window, mindTitle);
      const mindId = await window.evaluate(async (title) => {
        const all = await (
          globalThis as unknown as { incarnamind: CoreBridge }
        ).incarnamind.listMinds();
        return all.find((m) => m.title === title)?.id ?? "";
      }, mindTitle);
      expect(mindId).not.toBe("");

      const makeCheck = (text: string, says: string): ClaimCheckAttributes => ({
        id: randomUUID(),
        request: randomUUID(),
        action: "check-against-documents",
        text,
        state: "unsupported",
        scope: { folderId: null, widened: false },
        evidence: {
          passageId: "p1",
          documentId: sourceDoc.id,
          documentName: sourceDoc.name,
          contentHash: sourceDoc.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: EN_LINE,
          check: "found",
          checkReason: null,
        },
        says,
        calculation: null,
        unsupported: { word: "partly-supported", reason: says, covered: null, uncovered: null },
        excluded: [],
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [{ documentId: sourceDoc.id, contentHash: sourceDoc.contentHash }],
        checkedAt: "2026-11-14T09:30:00.000Z",
        providerId: "ollama",
        modelId: "local-model",
        reason: null,
        detail: null,
      });

      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "text",
                text: EN_LINE,
                marks: [
                  {
                    type: "claimCheck",
                    attrs: makeCheck(EN_LINE, "The Document’s “quote” doesn’t say that…"),
                  },
                ],
              },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "text",
                text: ZH_LINE,
                marks: [
                  {
                    type: "claimCheck",
                    attrs: makeCheck(ZH_LINE, "文档中写的是“人工核对”……并非“自动”——见原文。"),
                  },
                ],
              },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "text",
                text: MIXED_LINE,
                marks: [
                  {
                    type: "claimCheck",
                    attrs: makeCheck(MIXED_LINE, "The author’s “quote” 与“中文引文”不一致。"),
                  },
                ],
              },
            ],
          },
        ],
      };

      await window.getByTestId("mind-editor").evaluate((dom, doc) => {
        const editor = (dom as unknown as { editor?: Editor }).editor;
        if (!editor) throw new Error("Editor missing");
        editor.commands.setContent(doc);
      }, content);

      await expect(window.getByTestId("mind-editor")).toContainText(EN_LINE);
      // Editor marks only Chinese-context punctuation with .cjk-punct, keeping English marks untouched.
      const editorMarks = await window
        .getByTestId("mind-editor")
        .evaluate((root) =>
          [...root.querySelectorAll("p")].map((p) =>
            [...p.querySelectorAll("span.cjk-punct")].map((s) => s.textContent),
          ),
        );
      expect(editorMarks).toEqual([[], ["“", "”", "——", "‘", "’……"], ["“", "”……"]]);
      await window.screenshot({ path: testInfo.outputPath(`after-ui-default-${language}.png`) });

      // 1. Check record PDF (inside app viewer and outside in Chromium PDFium)
      const savedRecord = await (await coreOf(window)).evaluate(async (core, id) => {
        const res = await core.saveCheckRecord(id);
        return res.status === "saved" ? res.file.name : "";
      }, mindId);
      expect(savedRecord).toMatch(/\.pdf$/);
      const recordPdfPath = join(outDir, savedRecord);
      const recordPdfBytes = await readFile(recordPdfPath);
      const recordText = (await pdfText(recordPdfBytes)).join("\n");
      // macOS SF Pro maps its apostrophe glyph to U+02BC in Chromium PDF ToUnicode tables.
      expect(recordText).toMatch(/author[’ʼ]s/u);
      expect(recordText).toContain("人工核对");

      await addDocuments(window, [recordPdfPath]);
      const recordTitle = savedRecord.replace(/\.pdf$/u, "");
      await openDocumentFromAll(window, recordTitle);
      await expect(window.getByTestId("pdf-scroller").locator("canvas").first()).toBeVisible({
        timeout: 20_000,
      });
      await window.screenshot({
        path: testInfo.outputPath(`after-record-inside-${language}.png`),
      });

      const pdfWin = app.waitForEvent("window");
      await app.evaluate(async ({ BrowserWindow }, file) => {
        const win = new BrowserWindow({
          width: 1100,
          height: 860,
          useContentSize: true,
          enableLargerThanScreen: true,
          webPreferences: { plugins: true, backgroundThrottling: false },
        });
        await win.loadFile(file);
      }, recordPdfPath);
      const externalPdfPage = await pdfWin;
      await externalPdfPage.waitForLoadState("load");
      await externalPdfPage.waitForTimeout(1500);
      await externalPdfPage.screenshot({
        path: testInfo.outputPath(`after-record-outside-${language}.png`),
      });
      await externalPdfPage.close();

      // 2. Note exported as PDF
      const pdfExport = await (await coreOf(window)).evaluate(async (core, id) => {
        const res = await core.exportMind(id, { format: "pdf" });
        return { name: res.fileName, bytes: Array.from(res.data) };
      }, mindId);
      const notePdfPath = join(outDir, `note-${language}.pdf`);
      await writeFile(notePdfPath, Uint8Array.from(pdfExport.bytes));
      await addDocuments(window, [notePdfPath]);
      await openDocumentFromAll(window, `note-${language}`);
      await expect(window.getByTestId("pdf-scroller").locator("canvas").first()).toBeVisible({
        timeout: 20_000,
      });
      await window.screenshot({ path: testInfo.outputPath(`after-note-pdf-${language}.png`) });

      // 3. Note exported as HTML web page
      const htmlExport = await (await coreOf(window)).evaluate(async (core, id) => {
        const res = await core.exportMind(id, { format: "html" });
        return { name: res.fileName, text: new TextDecoder().decode(res.data) };
      }, mindId);
      const noteHtmlPath = join(outDir, `note-${language}.html`);
      await writeFile(noteHtmlPath, htmlExport.text, "utf8");
      const htmlPage = await openSavedPage(app, noteHtmlPath);
      await htmlPage.waitForLoadState("load");
      const htmlWidths = await measureGlyphWidths(htmlPage, {
        "html-serif": "var(--serif)",
        "html-sans": "var(--sans)",
      });
      expect(htmlWidths.en?.["html-serif"]?.["’"]).toBeLessThan(0.55);
      expect(htmlWidths.en?.["html-serif"]?.["”"]).toBeLessThan(0.75);
      expect(htmlWidths.en?.["html-sans"]?.["’"]).toBeLessThan(0.55);
      const htmlMarks = await htmlPage.evaluate(() =>
        [...document.querySelectorAll("main p")].map((p) =>
          [...p.querySelectorAll("span.cjk-punct")].map((s) => s.textContent),
        ),
      );
      expect(htmlMarks).toEqual([[], ["“", "”", "——", "‘", "’……"], ["“", "”……"]]);
      await htmlPage.screenshot({ path: testInfo.outputPath(`after-note-html-${language}.png`) });
      await htmlPage.close();

      // 4. Note exported as Word (.docx)
      const docxExport = await (await coreOf(window)).evaluate(async (core, id) => {
        const res = await core.exportMind(id, { format: "docx" });
        return { name: res.fileName, bytes: Array.from(res.data) };
      }, mindId);
      const zip = await JSZip.loadAsync(Uint8Array.from(docxExport.bytes));
      const docXml = (await zip.file("word/document.xml")?.async("string")) ?? "";
      expect(docXml).toContain('<w:rFonts w:hint="eastAsia"/>');
      expect(docXml).toContain('<w:rFonts w:hint="default"/>');
    }
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
    await removeDataFolder(sources);
    await removeDataFolder(outDir);
  }
});
