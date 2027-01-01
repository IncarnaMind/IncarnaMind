import { mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { paragraph, wordFile } from "../tests/helpers/word";
import { allItems, openAll, openFolderInAll } from "./all";
import {
  addDocuments,
  blocksUpdate,
  createDataFolder,
  dismissChatSetup,
  interceptShowItemInFolder,
  launchApp,
  mindNode,
  pathsShown,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

/*
 * Taking the Notes out (#5078): several chosen in All, a Folder's, or all of them, one file for
 * each in a new folder where exports go.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await Promise.all([dataDir, sources].map(removeDataFolder));
});

const setUp = (window: Page, out: string) =>
  window.evaluate(async (folder) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.setOutputLocation(folder);
    const reports = await core.createLibraryGroup({ name: "Reports", description: "" });
    for (const title of ["Q3 lease review", "Harbour Street summary", "Rent comparison"]) {
      const { id } = await core.createMind({ title });
      await core.moveToFolder({ mindIds: [id], documentIds: [], folderId: reports.id });
    }
    await core.createMind({ title: "Reading list" });
  }, out);

for (const language of ["en", "zh-CN"] as const) {
  const words =
    language === "en"
      ? {
          settings: "Settings",
          menu: "Export 4 notes…",
          folder: /^Exports › Notes \d{4}-\d\d-\d\d$/,
          done: "Exported 4 notes",
          one: "Exported 2 notes",
          failed: "1 note couldn’t be exported",
        }
      : {
          settings: "设置",
          menu: "导出 4 篇笔记…",
          folder: /^Exports › 笔记 \d{4}-\d\d-\d\d$/,
          done: "已导出 4 篇笔记",
          one: "已导出 2 篇笔记",
          failed: "1 篇笔记未能导出",
        };

  // protects=several Notes, a Folder's and all of them are each exported from where the User stands, to the folder the window named (#5078); fails_when=a way in is missing, the window names another place, or a Note that failed isn't named.
  test(`exporting several notes (${language})`, async () => {
    const out = join(sources, "Exports");
    await mkdir(out);
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1200, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setUp(window, out);
      await openAll(window);
      const items = allItems(window);
      await expect(items).toHaveCount(4);
      for (let at = 0; at < 4; at++) {
        await items
          .nth(at)
          .getByTestId("all-open")
          .click({ modifiers: ["ControlOrMeta"] });
      }
      await expect(window.getByTestId("all-selection-export")).toHaveText(words.menu);
      await items.nth(1).getByTestId("all-open").click({ button: "right" });
      const row = window.getByTestId("notes.export").filter({ visible: true });
      await expect(row).toHaveText(words.menu);
      await expect(window.getByTestId("selection.delete").filter({ visible: true })).toBeVisible();
      await screenshot(window, `notes-export-menu-${language}`);
      await row.click();

      const dialog = window.getByTestId("notes-export");
      const place = dialog.getByTestId("export-save-to");
      await expect(place).toHaveText(words.folder);
      const named = ((await place.textContent()) ?? "").split(" › ")[1] ?? "";
      await screenshot(window, `notes-export-window-${language}`);
      const cancel = translate(language, "export.cancel");
      await dialog.getByRole("button", { name: cancel, exact: true }).click();
      await expect(dialog).toBeHidden();
      expect(await readdir(out)).toEqual([]);
      await items.nth(1).getByTestId("all-open").click({ button: "right" });
      await row.click();
      await dialog.getByTestId("notes-export-start").click();
      await expect(dialog.getByRole("heading")).toHaveText(words.done);
      await expect(dialog.getByTestId("notes-exported-where")).toHaveText(words.folder);
      await screenshot(window, `notes-export-done-${language}`);
      await interceptShowItemInFolder(app);
      await dialog.getByTestId("notes-export-show").click();
      await expect.poll(() => pathsShown(app)).toEqual([join(await realpath(out), named)]);
      await dialog.getByTestId("notes-export-close").click();
      await expect(dialog).toBeHidden();
      expect((await readdir(join(out, named))).toSorted()).toEqual([
        "Reading list.docx",
        "Reports",
      ]);
      expect(await readdir(join(out, named, "Reports"))).toHaveLength(3);

      await window.keyboard.press("Escape");
      const folder = await openFolderInAll(window, "Reports");
      await folder.getByTestId("folder-menu").click();
      await window.getByTestId("notes.export").filter({ visible: true }).click();
      await expect(place).toHaveText("Exports › Reports");
      await dialog.getByTestId("export-format").selectOption("markdown");
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const gone = (await core.listMinds()).find((mind) => mind.title === "Rent comparison");
        if (gone) await core.deleteMind(gone.id);
      });
      await dialog.getByTestId("notes-export-start").click();
      await expect(dialog.getByRole("heading")).toHaveText(words.one);
      await expect(dialog.getByTestId("notes-export-failed")).toHaveText(words.failed);
      await expect(dialog.getByTestId("notes-export-failure")).toContainText("Rent comparison");
      await screenshot(window, `notes-export-failed-${language}`);
      await window.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      expect((await readdir(join(out, "Reports"))).toSorted()).toEqual([
        "Harbour Street summary.md",
        "Q3 lease review.md",
      ]);

      await window
        .getByTestId("sidebar-footer")
        .getByRole("button", { name: words.settings, exact: true })
        .click();
      await window.getByTestId("export-all-notes").click();
      await expect(dialog.getByRole("heading")).toContainText("3");
      await expect(place).toHaveText(`Exports › ${named} 2`);
      await screenshot(window, `notes-export-all-${language}`);

      // Stop keeps what is written so far, and says how far it came.
      await window.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        for (let at = 0; at < 150; at++) await core.createMind({ title: `Minute ${at}` });
      });
      await window.getByTestId("export-all-notes").click();
      await expect(dialog.getByRole("heading")).toContainText("153");
      await dialog.getByTestId("notes-export-start").click();
      const written = async () => {
        const inside = { recursive: true, withFileTypes: true } as const;
        const all = await readdir(join(out, `${named} 2`), inside).catch(() => []);
        return all.filter((each) => each.isFile()).length;
      };
      await expect.poll(written, { intervals: [20] }).toBeGreaterThan(0);
      await dialog.getByTestId("notes-export-stop").click();
      await expect(dialog.getByTestId("notes-exported")).toBeVisible();
      const kept = await written();
      expect(kept).toBeLessThan(153);
      await expect(dialog.getByTestId("notes-exported")).toContainText(
        translate(language, "export.notes.stopped", { done: `${kept}`, count: "153" }),
      );
      await screenshot(window, `notes-export-stopped-${language}`);
    } finally {
      await app.close();
    }
  });
}

const FACT = "Harbours publish the times of high water every 12 months.";

/** A Note whose check found it wrong, one that cites a Document kept in its Folder, and a Word file corrected but for its header. */
async function notesThatTell(window: Page) {
  const report = join(sources, "Harbour report.docx");
  await writeFile(
    report,
    wordFile({
      body: paragraph("Revenue rose to 4.2 million in 2025."),
      headers: { rIdH1: paragraph("Draft: 4.2 million") },
      sectPr: '<w:headerReference w:type="default" r:id="rIdH1"/><w:pgSz w:w="11906" w:h="16838"/>',
    }),
  );
  const paths = ["Tides.txt", "Fees.txt", "Ledger.txt"].map((name) => join(sources, name));
  for (const [at, path] of paths.entries()) await writeFile(path, `${FACT} Page ${at + 1}.`);
  await addDocuments(window, paths);
  const cited = await window.evaluate(async (quote) => {
    const documents = await (
      globalThis as unknown as { incarnamind: CoreBridge }
    ).incarnamind.listDocuments();
    return documents.map(({ id, name, contentHash }) => ({
      passageId: "p",
      documentId: id,
      documentName: name,
      contentHash,
      pageFrom: 1,
      pageTo: 1,
      quote,
      check: "found",
      checkReason: null,
    }));
  }, FACT);
  const by = (name: string) => {
    const found = cited.find((each) => each.documentName === name);
    if (!found) throw new Error(`${name} wasn't added.`);
    return found;
  };
  for (const [title, name] of [
    ["High water", "Tides"],
    ["Harbour fees", "Fees"],
  ] as const) {
    const text = "Harbours publish the times of high water every 6 months.";
    await writeNote(window, title, [
      {
        text,
        check: {
          id: crypto.randomUUID(),
          request: "check-1",
          action: "check-against-documents",
          state: "contradicted",
          text,
          says: FACT,
          evidence: by(name),
          scope: { folderId: null, widened: false },
          versions: [{ documentId: by(name).documentId, contentHash: by(name).contentHash }],
          excluded: [],
          checkedAt: "2026-10-22T09:00:00.000Z",
        },
      },
    ]);
  }
  const citing = blocksUpdate([
    mindNode("paragraph", { id: crypto.randomUUID() }, [FACT, mindNode("citation", by("Ledger"))]),
  ]);
  const state = await window.evaluate(
    async ([update, ledger, path]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const client = await core.createLibraryGroup({
        name: "Client A",
        description: "",
        keepInside: true,
      });
      await core.moveToFolder({ mindIds: [], documentIds: [ledger], folderId: client.id });
      const note = await core.createMind({ title: "Ledger notes" });
      await core.applyMindUpdate(note.id, new Uint8Array(update));
      const imported = await core.importWordFile({ path, origin: "own" });
      if (!imported.ok) throw new Error(imported.refusal);
      const opened = await core.openMind(imported.mind.id);
      return { id: imported.mind.id, state: Array.from(opened.state) };
    },
    [Array.from(citing), by("Ledger").documentId, report] as const,
  );
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(state.state));
  const known = Y.encodeStateVector(doc);
  for (const node of doc.getXmlFragment("blocks").createTreeWalker(() => true)) {
    if (!(node instanceof Y.XmlText)) continue;
    const at = node
      .toString()
      .replace(/<[^>]+>/g, "")
      .indexOf("4.2");
    if (at < 0) continue;
    node.insert(at + 2, "8");
    node.delete(at + 3, 1);
  }
  await window.evaluate(
    ([id, update]) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
        id,
        new Uint8Array(update),
      ),
    [state.id, Array.from(Y.encodeStateAsUpdate(doc, known))] as const,
  );
}

for (const language of ["en", "zh-CN"] as const) {
  const words =
    language === "en"
      ? {
          settings: "Settings",
          many: "Check comments name 2 of your Documents",
          named: ["Check comments name", "“Tides”", "“Fees”"],
          unnamed: "1 source not named: kept inside Client A",
          left: "4.2 million is still in “Harbour report.docx”. Change it in Word.",
        }
      : {
          settings: "设置",
          many: "核对批注写有你的 2 个文档名",
          named: ["核对批注写有文档名", "“Tides”", "“Fees”"],
          unnamed: "有 1 个来源未写出名称：仅在“Client A”内使用",
          left: "“Harbour report.docx”里仍是 4.2 million，请在 Word 中修改。",
        };

  // protects=whoever sends several Notes on is told what the files say of their Documents and what they still get wrong (#5062); fails_when=the window says only how many files were written, or says it of files that don't.
  test(`what the exported files tell (${language})`, async () => {
    const out = join(sources, "Exports");
    await mkdir(out);
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1200, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await window.evaluate(async (folder) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setOutputLocation(folder);
      }, out);
      await notesThatTell(window);
      const dialog = window.getByTestId("notes-export");
      const exportAll = async (format: "docx" | "markdown") => {
        await window.getByTestId("export-all-notes").click();
        await dialog.getByTestId("export-format").selectOption(format);
        await dialog.getByTestId("notes-export-start").click();
        await expect(dialog.getByTestId("notes-exported")).toBeVisible();
      };
      const tells = dialog.getByTestId("notes-export-tells");
      const unnamed = dialog.getByTestId("notes-export-unnamed-sources");
      const left = dialog.getByTestId("notes-export-left-figures");

      await window
        .getByTestId("sidebar-footer")
        .getByRole("button", { name: words.settings, exact: true })
        .click();
      await exportAll("docx");
      await expect(tells).toHaveText(words.many);
      await expect(unnamed).toHaveText(words.unnamed);
      await expect(left).toHaveText(words.left);
      await screenshot(window, `notes-export-tells-${language}`);
      await tells.getByTestId("told-sources").click();
      for (const part of words.named) await expect(tells).toContainText(part);
      await dialog.getByTestId("notes-export-close").click();
      await expect(dialog).toBeHidden();

      await exportAll("markdown");
      await expect(unnamed).toHaveText(words.unnamed);
      await expect(tells).toHaveCount(0);
      await expect(left).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
