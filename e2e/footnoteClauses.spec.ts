import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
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

const CONTRACT = "软件开发服务合同";
const CONTRACT_FILE = resolve(__dirname, `../resources/examples/contracts/zh-CN/${CONTRACT}.docx`);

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

test("two clauses of a Word contract, one cited twice, are two footnotes in the Note, on the card and in the PDF", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 860);
    await dismissChatSetup(window);
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        user: { language: "zh-CN" },
      }),
    );
    await newMind(window);
    await nameMind(window, "合同要点");
    const mindId = await window.getByTestId("mind-pane").getAttribute("data-mind-id");
    if (!mindId) throw new Error("No Note is open.");

    const file = join(sources, `${CONTRACT}.docx`);
    await copyFile(CONTRACT_FILE, file);
    await addDocuments(window, [file]);
    const cited = await window.evaluate(async (name) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const document = (await core.listDocuments()).find((each) => each.name === name);
      if (!document) throw new Error(`Missing Document ${name}`);
      const cite = async (text: string, unit: number) => ({
        ...(await core.citeSelection({ documentId: document.id, parts: [{ text, unit }] })),
        documentId: document.id,
        documentName: document.name,
      });
      return {
        scope: await cite("为甲方开发一套门店订货小程序", 2),
        secrecy: await cite("双方对在合作中知悉的对方的商业秘密和客户数据负有保密义务", 7),
      };
    }, CONTRACT);
    const citation = (of: (typeof cited)["scope"]) =>
      mindNode("citation", {
        passageId: of.passageId,
        documentId: of.documentId,
        documentName: of.documentName,
        contentHash: of.contentHash,
        pageFrom: of.pageFrom,
        pageTo: of.pageTo,
        location: of.location,
        quote: of.quote,
        check: of.check,
        checkReason: of.checkReason,
      });
    const update = blocksUpdate([
      paragraph("乙方开发门店订货小程序", citation(cited.scope), "。"),
      paragraph("双方负有保密义务", citation(cited.secrecy), "。"),
      // The Note lists its Citations at its foot once it holds a footnote of the User's own.
      paragraph("软件包括三个模块", citation(cited.scope), footnoteNode("已与法务核对。"), "。"),
    ]);
    await window.evaluate(
      ([id, bytes]) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
          id,
          new Uint8Array(bytes),
        ),
      [mindId, Array.from(update)] as const,
    );

    const expected = [`${CONTRACT}，第一条 开发内容`, `${CONTRACT}，第六条 保密`];
    const rows = window.getByTestId("footnote-area").getByTestId("footnote-row-citation");
    await expect(rows).toHaveCount(2);
    for (const [index, row] of expected.entries()) {
      await expect(rows.nth(index)).toContainText(row);
    }
    const chips = window.getByTestId("mind-editor").getByTestId("citation-chip");
    await expect(chips).toHaveText(["1", "2", "1"]);
    await motionSettled(window);
    await screenshot(window, "zh-note-footnotes");

    await pointAndClick(window, chips.nth(1));
    const card = window.getByTestId("citation-card");
    await expect(card).toContainText("第六条 保密");
    await expect(card).not.toContainText("§");
    await motionSettled(window);
    await screenshot(window, "zh-citation-card");

    const exported = await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return Array.from((await core.exportMind(id, { format: "pdf" })).data);
    }, mindId);
    const printed = (await pdfText(new Uint8Array(exported))).join("").replace(/\s+/g, "");
    for (const row of expected) {
      expect(printed.split(row.replace(/\s+/g, ""))).toHaveLength(2);
    }
  } finally {
    await app.close();
  }
});
