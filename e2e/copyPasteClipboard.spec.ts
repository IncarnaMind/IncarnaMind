/**
 * Real system-clipboard copy/paste and real Chromium PDF export read-back spec (#copy-paste-walk).
 * Runs on GitHub only (Linux, macOS, Windows) because it writes to the real system clipboard.
 */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge, Document } from "../src/core/api";
import {
  addDocuments,
  blocksUpdate,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  launchApp,
  type MindChild,
  mindNode,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  savedPath,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
} from "./app";

const TRACKING_GIF =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const LANGUAGES = [
  {
    language: "en" as const,
    wordBanner: "Q4 Harbour Summary",
    wordCol1: "Berth",
    wordCol2: "Revenue",
    wordRowLabel: "Code 0042",
    wordAmount: "$48,250.50",
    wordHidden: "HIDDEN_WORD_EN_91",
    wordDeleted: "DELETED_TRACKED_EN_91",
    wordComment: "PRIVATE_COMMENT_EN_91",
    webHeading: "Coastal Survey Notes",
    webBody: "Ferry traffic rose 14.5% on 2026-04-12.",
    webLink: "harbour archive",
    webCode: 'const berth = "0042";',
    webHidden: "HIDDEN_WEB_EN_91",
    webScript: "SCRIPT_WEB_EN_91",
    docName: "TidesSource",
    docText: "Spring tides happen at new moon in April.",
    citedLine: "Tide claim verified",
  },
  {
    language: "zh-CN" as const,
    wordBanner: "第四季度港口汇总",
    wordCol1: "泊位",
    wordCol2: "营收",
    wordRowLabel: "编号0042",
    wordAmount: "¥48,250.50",
    wordHidden: "隐藏文本ZH91",
    wordDeleted: "已删修订ZH91",
    wordComment: "内部批注ZH91",
    webHeading: "海岸调研纪要",
    webBody: "2026年4月12日渡轮客流增长14.5%。",
    webLink: "港口档案",
    webCode: 'const berth = "0042";',
    webHidden: "网页隐藏ZH91",
    webScript: "网页脚本ZH91",
    docName: "潮汐来源",
    docText: "大潮出现在四月新月前后。",
    citedLine: "潮汐数据已核对",
  },
] as const;

const bridge = (window: Page) => ({
  documents: () =>
    window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    ),
  createFolder: (name: string, keepInside: boolean) =>
    window.evaluate(
      ([n, k]) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.createLibraryGroup({
          name: n,
          description: "Clipboard walk test folder",
          keepInside: k,
        }),
      [name, keepInside] as const,
    ),
  assignDocument: (documentId: string, groupId: string) =>
    window.evaluate(
      ([d, g]) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.assignDocumentGroup(
          d,
          g,
        ),
      [documentId, groupId] as const,
    ),
  readDocumentText: (documentId: string) =>
    window.evaluate(
      (id) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.readDocumentText(id),
      documentId,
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
});

const folders: string[] = [];
const makeFolder = async () => {
  const dir = await createDataFolder();
  folders.push(dir);
  return dir;
};

test.afterEach(async () => {
  for (const dir of folders.splice(0)) await removeDataFolder(dir);
});

for (const cfg of LANGUAGES) {
  test(`real clipboard: paste Word table & web page, undo, and copy part of a Note into another (${cfg.language})`, async () => {
    const dataDir = await makeFolder();
    const sources = await makeFolder();
    const home = await makeFolder();
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1200, 800);
      await dismissChatSetup(window);
      await setLanguage(window, cfg.language);

      const sourcePath = join(sources, `${cfg.docName}.txt`);
      await writeFile(sourcePath, cfg.docText);
      await addDocuments(window, [sourcePath]);
      await expect
        .poll(async () => (await bridge(window).documents()).map((d) => d.status))
        .toEqual(["ready"]);
      const [doc] = (await bridge(window).documents()) as [Document];

      // Watch for any outbound network request triggered by pasting a web page.
      const externalRequests: string[] = [];
      window.on("request", (req) => {
        const url = req.url();
        if (/^https?:\/\//i.test(url) && !/^https?:\/\/(?:127\.0\.0\.1|localhost)\b/i.test(url)) {
          externalRequests.push(url);
        }
      });

      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await pointAndClick(window, editor);

      // 1. Paste a Word table via the real system clipboard, then Undo and Redo.
      const wordHtml =
        `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">` +
        `<body><!--StartFragment-->` +
        `<p class=MsoNormal><span style="mso-hide:all;display:none">${cfg.wordHidden}</span>` +
        `<del cite="mailto:a" datetime="2026-03-01">${cfg.wordDeleted}</del>` +
        `<span class=MsoCommentReference><a class=msocomanchor href="#_msocom_1">[AB1]</a></span></p>` +
        `<table class=MsoTableGrid border=1>` +
        `<tr><th colspan="2"><p class=MsoNormal>${cfg.wordBanner}</p></th></tr>` +
        `<tr><th><p class=MsoNormal>${cfg.wordCol1}</p></th><th><p class=MsoNormal>${cfg.wordCol2}</p></th></tr>` +
        `<tr><td><p class=MsoNormal>${cfg.wordRowLabel}</p></td><td><p class=MsoNormal>${cfg.wordAmount}</p></td></tr>` +
        `</table>` +
        `<div style='mso-element:comment-list'><div class=msocomtxt><p class=MsoCommentText>${cfg.wordComment}</p></div></div>` +
        `<!--EndFragment--></body></html>`;

      await app.evaluate(
        ({ clipboard, ClipboardItem }, payload) =>
          clipboard.write([
            new ClipboardItem({ "text/html": payload.html, "text/plain": payload.text }),
          ]),
        { html: wordHtml, text: `${cfg.wordBanner}\n${cfg.wordRowLabel}\t${cfg.wordAmount}` },
      );
      await window.keyboard.press("ControlOrMeta+v");

      await expect(editor.locator("table")).toHaveCount(1);
      await expect(editor).toContainText(cfg.wordBanner);
      await expect(editor).toContainText(cfg.wordRowLabel);
      await expect(editor).toContainText(cfg.wordAmount);
      await expect(editor).not.toContainText(cfg.wordHidden);
      await expect(editor).not.toContainText(cfg.wordDeleted);
      await expect(editor).not.toContainText(cfg.wordComment);

      // One Undo takes the whole Word table paste back; Redo brings it back.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator("table")).toHaveCount(0);
      await expect(editor).not.toContainText(cfg.wordBanner);
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor.locator("table")).toHaveCount(1);
      await expect(editor).toContainText(cfg.wordAmount);

      // 2. Paste a web page with hidden text, scripts, tracking pixels and remote images.
      await editor.evaluate((dom) => {
        const tiptap = (dom as unknown as { editor: Editor }).editor;
        tiptap.commands.insertContentAt(tiptap.state.doc.content.size, { type: "paragraph" });
        tiptap.commands.setTextSelection(tiptap.state.doc.content.size - 1);
        tiptap.view.focus();
      });

      const webHtml =
        `<!doctype html><html><head><style>.x{color:red}</style></head><body>` +
        `<div><script>window.__x="${cfg.webScript}"</script>` +
        `<h2>${cfg.webHeading}</h2>` +
        `<p>${cfg.webBody} <a class="ext" href="https://harbour.example/doc">${cfg.webLink}</a></p>` +
        `<span style="display:none">${cfg.webHidden}</span>` +
        `<img src="https://tracker.example/pixel.gif" width="1" height="1" alt="">` +
        `<img src="${TRACKING_GIF}" width="1" height="1" alt="">` +
        `<pre><code class="language-ts">${cfg.webCode}</code></pre>` +
        `</div></body></html>`;

      await app.evaluate(
        ({ clipboard, ClipboardItem }, payload) =>
          clipboard.write([
            new ClipboardItem({ "text/html": payload.html, "text/plain": payload.text }),
          ]),
        { html: webHtml, text: `${cfg.webHeading}\n${cfg.webBody}\n${cfg.webCode}` },
      );
      await window.keyboard.press("ControlOrMeta+v");

      await expect(editor).toContainText(cfg.webHeading);
      await expect(editor).toContainText(cfg.webBody);
      await expect(editor).toContainText(cfg.webLink);
      await expect(editor.locator("pre code")).toContainText(cfg.webCode);
      await expect(editor).not.toContainText(cfg.webHidden);
      await expect(editor).not.toContainText(cfg.webScript);
      await expect(editor.locator("img")).toHaveCount(0);
      expect(externalRequests).toEqual([]);

      // Undo removes the web page paste while keeping the Word table.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).not.toContainText(cfg.webHeading);
      await expect(editor.locator("table")).toHaveCount(1);
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect(editor).toContainText(cfg.webHeading);

      // 3. Add a cited paragraph, select a PART of the Note (not all), copy via real clipboard,
      //    and paste into a second Note.
      await editor.evaluate(
        (dom, payload) => {
          const tiptap = (dom as unknown as { editor: Editor }).editor;
          tiptap.commands.insertContentAt(tiptap.state.doc.content.size, {
            type: "paragraph",
            content: [
              { type: "text", text: `${payload.citedLine} ` },
              {
                type: "citation",
                attrs: {
                  id: "cite-real-clip-1",
                  passageId: "p-1",
                  documentId: payload.doc.id,
                  documentName: payload.doc.name,
                  contentHash: payload.doc.contentHash,
                  pageFrom: 1,
                  pageTo: 1,
                  location: { kind: "page", from: 1, to: 1 },
                  quote: payload.docText,
                  check: "found",
                  checkReason: null,
                },
              },
            ],
          });
        },
        { citedLine: cfg.citedLine, doc, docText: cfg.docText },
      );
      await expect(editor.getByTestId("citation")).toHaveCount(1);

      // Select only the web heading through the cited paragraph (leaving the Word table unselected).
      await app.evaluate(({ clipboard }) => clipboard.writeText("CLIPBOARD_SENTINEL"));
      await editor.evaluate((dom, startWord) => {
        const tiptap = (dom as unknown as { editor: Editor }).editor;
        let from = -1;
        tiptap.state.doc.descendants((node, pos) => {
          if (from < 0 && node.isText && node.text?.includes(startWord)) {
            from = pos;
            return false;
          }
          return true;
        });
        if (from < 0) throw new Error("Partial copy start not found");
        tiptap.commands.setTextSelection({ from, to: tiptap.state.doc.content.size - 1 });
        tiptap.view.focus();
      }, cfg.webHeading);

      await window.keyboard.press("ControlOrMeta+c");
      await expect
        .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
        .toContain(cfg.citedLine);

      // Paste into a brand-new second Note.
      await newMind(window);
      const second = window.getByTestId("mind-editor");
      await pointAndClick(window, second);
      await window.keyboard.press("ControlOrMeta+v");

      await expect(second).toContainText(cfg.webHeading);
      await expect(second).toContainText(cfg.webBody);
      await expect(second).toContainText(cfg.webCode);
      await expect(second).toContainText(cfg.citedLine);
      await expect(second.getByTestId("citation")).toHaveCount(1);
      // Unselected Word table must not have been copied.
      await expect(second).not.toContainText(cfg.wordBanner);
    } finally {
      await app.close();
    }
  });
}

test("real Chromium PDF export read back with our own PDF reader holds EN & ZH words, table and footnotes across pages and withholds disallowed content", async () => {
  const dataDir = await makeFolder();
  const sources = await makeFolder();
  const out = await makeFolder();
  const home = await makeFolder();
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1200, 800);
    await dismissChatSetup(window);

    await writeFile(join(sources, "Harbour.txt"), "Harbour revenue reached 412,500 in 2026.");
    await writeFile(join(sources, "港口.txt"), "2026年港口营收达到412,500元。");
    await writeFile(join(sources, "VaultSecret.txt"), "Classified payout 999,888.");
    await addDocuments(window, [
      join(sources, "Harbour.txt"),
      join(sources, "港口.txt"),
      join(sources, "VaultSecret.txt"),
    ]);
    await expect
      .poll(async () => (await bridge(window).documents()).map((d) => d.status))
      .toEqual(["ready", "ready", "ready"]);

    const docs = await bridge(window).documents();
    const harbour = docs.find((d) => d.name === "Harbour");
    const portZh = docs.find((d) => d.name === "港口");
    const vaultDoc = docs.find((d) => d.name === "VaultSecret");
    if (!harbour || !portZh || !vaultDoc) throw new Error("Missing test source documents");

    const vault = await bridge(window).createFolder("VaultPrivate", true);
    await bridge(window).assignDocument(vaultDoc.id, vault.id);

    await newMind(window);
    await nameMind(window, "Bilingual PDF Walk");
    const mindId = await window.getByTestId("mind-pane").getAttribute("data-mind-id");
    if (!mindId) throw new Error("No open Note");

    const para = (...children: MindChild[]) =>
      mindNode("paragraph", { id: randomUUID() }, children);
    const cell = (kind: "tableHeader" | "tableCell", text: string) =>
      mindNode(kind, { colspan: 1, rowspan: 1 }, [para(text)]);
    const cite = (doc: Document, page: number, quote: string) =>
      mindNode("citation", {
        passageId: `p-${doc.id}`,
        documentId: doc.id,
        documentName: doc.name,
        contentHash: doc.contentHash,
        pageFrom: page,
        pageTo: page,
        location: { kind: "page", from: page, to: page },
        quote,
        check: "found",
        checkReason: null,
      });

    // Build a multi-page bilingual Note with paragraphs, a 32-row table, footnotes,
    // a Question (must stay out), and a walled Citation (must be withheld).
    const blocks = [
      mindNode("heading", { id: randomUUID(), level: 1 }, ["Bilingual Report 双语报告"]),
      mindNode("question", { id: randomUUID() }, ["DO_NOT_EXPORT_QUESTION_99?"]),
      para(
        "Opening summary reaches $412,500",
        cite(harbour, 1, "Harbour revenue reached 412,500 in 2026."),
        " with footnote",
        mindNode("footnote", { id: randomUUID() }, ["UserFootnoteEN99"]),
        ".",
      ),
      para(
        "中文摘要记录营收412,500元",
        cite(portZh, 1, "2026年港口营收达到412,500元。"),
        "并附脚注",
        mindNode("footnote", { id: randomUUID() }, ["用户中文脚注99"]),
        "。",
      ),
      para("Walled note ", cite(vaultDoc, 1, "Classified payout 999,888.")),
      ...Array.from({ length: 18 }, (_, i) =>
        para(
          `SectionParagraph_${i + 1} records harbour inspection data for berth ${String(i + 1).padStart(4, "0")} and 中文段落${i + 1} 正常记录。`,
        ),
      ),
      mindNode("table", { id: randomUUID() }, [
        mindNode("tableRow", {}, [
          cell("tableHeader", "Berth 泊位"),
          cell("tableHeader", "Value 金额"),
        ]),
        ...Array.from({ length: 28 }, (_, i) =>
          mindNode("tableRow", {}, [
            cell("tableCell", `TableRow_${i + 1}`),
            cell("tableCell", `数据行_${i + 1}`),
          ]),
        ),
      ]),
      para("ClosingMarker_END 结尾标记。"),
    ];

    await bridge(window).write(mindId, blocksUpdate(blocks));
    await expect(window.getByTestId("mind-editor")).toContainText("ClosingMarker_END");

    await setOutputLocation(window, out);
    await exportFromMenu(window, "pdf");
    const pdfPath = await savedPath(window, "Bilingual PDF Walk.pdf");

    // Read the exported PDF back through IncarnaMind's own PDF reader (`addDocuments` + `readDocumentText`).
    await addDocuments(window, [pdfPath]);
    await expect
      .poll(
        async () =>
          (await bridge(window).documents()).find((d) => d.name === "Bilingual PDF Walk")?.status,
      )
      .toBe("ready");
    const exportedDoc = (await bridge(window).documents()).find(
      (d) => d.name === "Bilingual PDF Walk",
    );
    if (!exportedDoc) throw new Error("Exported PDF document not found in Library");
    const { pages } = await bridge(window).readDocumentText(exportedDoc.id);
    expect(pages.length).toBeGreaterThanOrEqual(2);

    const joined = pages
      .map((p) => p.text)
      .join("\n")
      .replace(/\s+/g, " ");
    const expectedOrder = [
      "Bilingual Report",
      "双语报告",
      "Opening summary reaches $412,500",
      "中文摘要记录营收412,500元",
      "SectionParagraph_1",
      "中文段落1",
      "SectionParagraph_18",
      "中文段落18",
      "TableRow_1",
      "数据行_1",
      "TableRow_28",
      "数据行_28",
      "ClosingMarker_END",
      "结尾标记",
    ];
    let cursor = 0;
    for (const token of expectedOrder) {
      const at = joined.indexOf(token, cursor);
      expect(at, `expected "${token}" in order after index ${cursor}`).toBeGreaterThanOrEqual(0);
      cursor = at + token.length;
    }
    // Footnotes & open Citations included; Question & walled Document withheld.
    expect(joined).toContain("UserFootnoteEN99");
    expect(joined).toContain("用户中文脚注99");
    expect(joined).toContain("Harbour, p. 1");
    expect(joined).toContain("港口, p. 1");
    expect(joined).toContain("Kept inside its Folder");
    expect(joined).not.toContain("DO_NOT_EXPORT_QUESTION_99");
    expect(joined).not.toContain("VaultSecret");
    expect(joined).not.toContain("999,888");
  } finally {
    await app.close();
  }
});
