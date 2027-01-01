import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge, Document } from "../src/core/api";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../src/core/api";
import { targetHash } from "../src/shared/proposals";
import { openFromAllByKey } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

let dataDir: string;
let sources: string;
let home: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, home]) await removeDataFolder(dir);
});

test("turning a Block into Code keeps meaningful content and turns line breaks into newlines", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1280, 820);
    await dismissChatSetup(window);
    await setLanguage(window, "en");

    const sourcePath = join(sources, "Tide Notes.txt");
    await writeFile(sourcePath, "Spring tides peak along the outer pier.");
    await addDocuments(window, [sourcePath]);
    await expect
      .poll(async () =>
        window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await core.listDocuments()).map((d) => d.status);
        }),
      )
      .toEqual(["ready"]);
    const [doc] = (await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return core.listDocuments();
    })) as [Document];

    // Seed one Note holding: (0) formatted + line-break paragraph, (1) cited paragraph, (2) hidden rewritten paragraph.
    const yDoc = new Y.Doc();
    const blocks = yDoc.getXmlFragment(MIND_CONTENT_FIELD);
    yDoc.transact(() => {
      const p0 = new Y.XmlElement("paragraph");
      p0.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-plain");
      const t0 = new Y.XmlText();
      t0.insert(0, "First line", { bold: {} });
      p0.insert(0, [t0, new Y.XmlElement("hardBreak"), new Y.XmlText("Second line")]);

      const p1 = new Y.XmlElement("paragraph");
      p1.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-cited");
      const cite = new Y.XmlElement(CITATION_NODE);
      cite.setAttribute("documentId", doc.id);
      cite.setAttribute("documentName", doc.name);
      cite.setAttribute("contentHash", doc.contentHash);
      cite.setAttribute("quote", "Spring tides peak");
      p1.insert(0, [new Y.XmlText("Cited claim "), cite, new Y.XmlText(".")]);

      const p2 = new Y.XmlElement("paragraph");
      p2.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-rewritten");
      const t2 = new Y.XmlText();
      const ref = {
        id: "prop-code-1",
        request: "req-code-1",
        target: targetHash("HIDDEN_OLD_TEXT"),
      };
      t2.insert(0, "HIDDEN_OLD_TEXT", { [PROPOSAL_DELETE_MARK]: ref });
      t2.insert("HIDDEN_OLD_TEXT".length, "Visible rewritten line.", {
        [PROPOSAL_INSERT_MARK]: ref,
        [GENERATED_MARK]: {},
      });
      p2.insert(0, [t2]);

      blocks.push([p0, p1, p2]);
    });
    const update = Array.from(Y.encodeStateAsUpdate(yDoc));
    const mindId = await window.evaluate(async (bytes) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: "Code block guard" });
      await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
      return mind.id;
    }, update);

    await openFromAllByKey(window, `mind:${mindId}`);
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(editor).toBeVisible();

    // 1. Formatted + hardBreak paragraph turns into Code with newline preserved and no notice.
    await pointAndClick(window, editor.locator("p", { hasText: "First line" }).first());
    await window.keyboard.press("ControlOrMeta+Alt+c");
    await expect(editor.locator("pre code")).toHaveCount(1);
    await expect(editor.locator("pre code")).toHaveText("First line\nSecond line");
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    // Toggle back to paragraph.
    await window.keyboard.press("ControlOrMeta+Alt+c");
    await expect(editor.locator("pre code")).toHaveCount(0);

    const lineStart = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";
    const lineEnd = process.platform === "darwin" ? "Meta+ArrowRight" : "End";

    // 2. Cited paragraph: /code removes "/code", keeps Citation, shows one short notice.
    const citedP = editor.locator("p", { hasText: "Cited claim" }).first();
    await pointAndClick(window, citedP);
    await window.keyboard.press(lineEnd);
    await window.keyboard.type(" /code");
    await expect(window.getByTestId("slash-item-code")).toBeVisible();
    await window.getByTestId("slash-item-code").click();
    await expect(editor.locator("pre code")).toHaveCount(0);
    await expect(citedP).not.toContainText("/code");
    await expect(citedP.getByTestId("citation-chip")).toHaveCount(1);
    await expect(window.getByTestId("error-notice-message")).toContainText(
      "Code can hold only text.",
    );
    await window.getByTestId("error-notice-dismiss").click();
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // 3. Rewritten paragraph: Mod-Alt-c refuses, keeps hidden original hidden, shows notice.
    const rewrittenP = editor.locator("p.change-rewritten").first();
    await pointAndClick(window, rewrittenP);
    await window.keyboard.press("ControlOrMeta+Alt+c");
    await expect(editor.locator("pre code")).toHaveCount(0);
    await expect(rewrittenP).toContainText("Visible rewritten line.");
    await expect(rewrittenP.locator("del.proposal-delete")).toBeHidden();
    await expect(window.getByTestId("error-notice-message")).toContainText(
      "Code can hold only text.",
    );
    await window.getByTestId("error-notice-dismiss").click();
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // 4. Cited paragraph: typing "``` " at start stays as plain text with NO notice.
    await pointAndClick(window, citedP);
    await window.keyboard.press(lineStart);
    await window.keyboard.type("``` ");
    await expect(editor.locator("pre code")).toHaveCount(0);
    await expect(citedP).toContainText("``` Cited claim");
    await expect(citedP.getByTestId("citation-chip")).toHaveCount(1);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // 5. Switch to zh-CN and verify localized notice wording on screen.
    await setLanguage(window, "zh-CN");
    await pointAndClick(window, citedP);
    await window.keyboard.press("ControlOrMeta+Alt+c");
    await expect(window.getByTestId("error-notice-message")).toContainText(
      "代码块只能包含纯文本。",
    );
    await window.getByTestId("error-notice-dismiss").click();
  } finally {
    await app.close();
  }
});
