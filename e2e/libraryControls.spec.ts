import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import {
  allItem,
  allItems,
  fromAllItemMenu,
  openAll,
  openDocumentFromAll,
  openFolderInAll,
  sidebarFolder,
} from "./all";
import {
  addDocuments,
  capture,
  catchCopies,
  copied,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  dragBy,
  editFolderInLibrary,
  expectHomeInFront,
  frontMindName,
  interceptOpenExternal,
  interceptShowItemInFolder,
  launchApp,
  linkFolderFromSidebar,
  openDocumentAt,
  openLinkedFolder,
  openLinkedFolderMenu,
  pathsShown,
  pointAndClick,
  removeDataFolder,
  runCommand,
  useOutputLocation as saveNewFilesIn,
  setLanguage,
  setWindowSize,
  slideSelect,
  urlsOpened,
  writeNote,
} from "./app";

/*
 * The Library's smaller controls, each pressed as a person would and looked at for what it did
 * (#332), at the width of a small laptop.
 */

const COSTS = `# Harbour costs

A contingency of 4% is held for weather delays.

The programme allows 18 months from notice to handover.
`;
const SMALL_LAPTOP = { width: 1024, height: 700 };

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  for (const dir of [dataDir, sources]) await removeDataFolder(dir);
});

const undoMessage = (window: Page) => window.getByTestId("undo-message");
const noteNames = async (window: Page) =>
  (await coreOf(window)).evaluate(async (core) =>
    (await core.listMinds()).map((mind) => mind.title).sort(),
  );
const chooseTogether = async (window: Page, names: readonly string[]) => {
  for (const name of names) {
    await pointAndClick(window, allItem(window, name).getByTestId("all-open"), {
      modifiers: ["ControlOrMeta"],
    });
  }
};

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=a Folder's form, a Linked folder's line and panel, several items together and Recently deleted do what their words say; fails_when=a press does nothing, changes something else, or the form's Cancel keeps a change.
  test(`a Folder's form, a Linked folder, several items together and Recently deleted (${language})`, async () => {
    test.setTimeout(150_000);
    const archive = join(sources, "Archive");
    await mkdir(archive);
    await writeFile(join(archive, "Old survey.txt"), "The old survey found the quay sound.\n");
    await writeFile(join(sources, "Harbour costs.md"), COSTS);
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, SMALL_LAPTOP.width, SMALL_LAPTOP.height);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await interceptShowItemInFolder(app);
      await catchCopies(window);
      await (await coreOf(window)).evaluate((core) =>
        core.createLibraryGroup({ name: "Finance", description: "" }),
      );
      for (const title of ["Q3 review", "Rent comparison", "Reading list"]) {
        await writeNote(window, title, [{ text: `${title}, written in October.` }]);
      }
      await addDocuments(window, [join(sources, "Harbour costs.md")]);

      await runCommand(window, "library.open", t("all.open.command"));
      await expect(window.getByTestId("all-page")).toBeVisible();
      await runCommand(window, "home.open", t("home.title"));
      await expectHomeInFront(window);

      // The Folder's form: Save keeps the name and the choice of evidence, Cancel neither.
      const folder = async () =>
        (await coreOf(window)).evaluate(async (core) => {
          const [first] = (await core.getLibrary()).groups;
          return first && { name: first.name, countsOwnFiles: first.countsOwnFiles };
        });
      let form = await editFolderInLibrary(window, "Finance");
      const nameField = form.getByLabel(t("library.name"), { exact: true });
      await expect(nameField).toBeFocused();
      await nameField.fill("Finance 2026");
      const counts = form.getByTestId("folder-counts-own-files");
      await expect(counts).not.toBeChecked();
      await pointAndClick(window, counts);
      await expect(counts).toBeChecked();
      await capture(window, `folder-form-${language}`);
      await pointAndClick(window, form.getByRole("button", { name: t("library.save") }));
      await expect(form).toHaveCount(0);
      await expect(window.getByTestId("all-folder-line")).toContainText("Finance 2026");
      await expect(sidebarFolder(window, "Finance 2026")).toBeVisible();
      expect(await folder()).toEqual({ name: "Finance 2026", countsOwnFiles: true });

      form = await editFolderInLibrary(window, "Finance 2026");
      await expect(counts).toBeChecked();
      await nameField.fill("Something else");
      await pointAndClick(window, counts);
      await pointAndClick(window, form.getByRole("button", { name: t("library.cancel") }));
      await expect(form).toHaveCount(0);
      await expect(window.getByTestId("all-folder-line")).toContainText("Finance 2026");
      expect(await folder()).toEqual({ name: "Finance 2026", countsOwnFiles: true });

      // Get info of a Document and of a Linked folder that is no Folder: its path, and where it is.
      const info = window.getByTestId("info-panel");
      const pathAndPlace = async (path: string) => {
        await expect(info).toBeVisible();
        await pointAndClick(window, info.getByTestId("info-copy-path"));
        await expect.poll(() => copied(window)).toBe(path);
        await pointAndClick(window, info.getByTestId("info-show"));
        await expect.poll(async () => (await pathsShown(app)).at(-1)).toBe(path);
      };
      await openFolderInAll(window, "Finance 2026");
      await pointAndClick(window, window.getByTestId("all-folder-clear"));
      await fromAllItemMenu(window, allItem(window, "Harbour costs"), "file.info");
      await pathAndPlace(join(sources, "Harbour costs.md"));
      await capture(window, `info-document-${language}`);
      await window.keyboard.press("Escape");
      await expect(info).toHaveCount(0);

      await linkFolderFromSidebar(app, window, archive);
      await openLinkedFolder(window, "Archive");
      const bound = window.getByTestId("all-folder-line");
      await (await openLinkedFolderMenu(bound)).getByTestId("linkedFolder.fileAsFolder").click();
      await expect(bound).toHaveCount(0);
      await openFolderInAll(window, "Archive");
      const linked = window.getByTestId("all-linked-line");
      await expect(allItems(window)).toHaveCount(1);
      await pointAndClick(window, linked.getByTestId("linked-folder-menu"));
      await pointAndClick(
        window,
        linked.getByTestId("linked-folder-actions").getByTestId("file.info"),
      );
      await pathAndPlace(archive);
      await capture(window, `info-linked-folder-${language}`);
      await window.keyboard.press("Escape");
      await expect(info).toHaveCount(0);

      // × on its line shows every item again.
      await pointAndClick(window, linked.getByTestId("all-folder-clear"));
      await expect(linked).toHaveCount(0);
      await expect(allItem(window, "Q3 review")).toBeVisible();
      await expect(allItem(window, "Old survey")).toBeVisible();

      // Two Notes held together: Export opens on both, Delete deletes both, in one step.
      const bar = window.getByTestId("all-selection");
      await chooseTogether(window, ["Q3 review", "Rent comparison"]);
      await expect(bar.getByRole("status")).toHaveText(t("all.selected", { count: 2 }));
      await expect(bar.getByTestId("all-selection-export")).toHaveText(
        t("export.notes.menu.other", { count: 2 }),
      );
      await capture(window, `selection-bar-${language}`);
      await pointAndClick(window, bar.getByTestId("all-selection-export"));
      const exporting = window.getByTestId("notes-export");
      await expect(exporting).toBeVisible();
      await expect(exporting.getByRole("heading")).toContainText("2");
      await window.keyboard.press("Escape");
      await expect(exporting).toBeHidden();
      await expect(bar).toBeVisible();
      await pointAndClick(window, bar.getByTestId("all-selection-delete"));
      await expect(bar).toHaveCount(0);
      await expect(undoMessage(window)).toHaveText(t("object.deleted.items", { count: 2 }));
      await expect.poll(() => noteNames(window)).toEqual(["Reading list"]);

      // A Note and a Document held together, from ⌘K: moved to a Folder, then deleted.
      const both = ["Reading list", "Harbour costs"];
      await chooseTogether(window, both);
      await runCommand(window, "selection.moveTo", t("selection.moveTo", { count: 2 }));
      const picker = window.getByTestId("move-to-picker");
      await expect(picker).toBeVisible();
      await pointAndClick(
        window,
        picker.getByTestId("move-to-option").filter({ hasText: "Finance 2026" }),
      );
      await expect(picker).toBeHidden();
      await openFolderInAll(window, "Finance 2026");
      await expect(allItems(window)).toHaveCount(2);
      await window.keyboard.press("Escape");
      await expect(bar).toHaveCount(0);
      await chooseTogether(window, both);
      await runCommand(window, "selection.delete", t("selection.delete", { count: 2 }));
      await expect(allItems(window)).toHaveCount(0);
      await expect.poll(() => noteNames(window)).toEqual([]);
      await pointAndClick(window, window.getByTestId("all-folder-clear"));

      // Recently deleted: a click on a row holds it, the box holds all or none, Clear lets go.
      const heading = window.getByTestId("deleted-heading");
      await expect(heading).toHaveText(t("all.deleted", { count: 4 }));
      await pointAndClick(window, heading);
      const deleted = window.getByTestId("deleted-item");
      const held = window.getByTestId("deleted-selection");
      const all = held.getByTestId("deleted-select-all");
      await expect(deleted).toHaveCount(4);
      await pointAndClick(window, deleted.first().getByTestId("deleted-name"));
      await expect(held).toContainText(t("deleted.selected", { count: 1 }));
      await expect(deleted.first()).toHaveAttribute("data-selected", "");
      await expect(all).toBeChecked({ indeterminate: true });
      await pointAndClick(window, all);
      await expect(held).toContainText(t("deleted.selected", { count: 4 }));
      await expect(all).toBeChecked();
      await capture(window, `deleted-all-held-${language}`);
      await pointAndClick(window, all);
      await expect(held).toHaveCount(0);
      await pointAndClick(window, deleted.nth(1).getByTestId("deleted-name"));
      await pointAndClick(window, held.getByTestId("deleted-clear"));
      await expect(held).toHaveCount(0);
      await expect(deleted).toHaveCount(4);

      // Emptying it from ⌘K asks first: Cancel keeps everything.
      const ask = window.getByTestId("delete-permanently-dialog");
      await runCommand(window, "deleted.empty", t("deleted.emptyAction"));
      await expect(ask.getByRole("heading")).toHaveText(t("deleted.confirm.title.empty"));
      await pointAndClick(window, ask.getByRole("button", { name: t("deleted.confirm.cancel") }));
      await expect(ask).toBeHidden();
      await expect(deleted).toHaveCount(4);
      await runCommand(window, "deleted.empty", t("deleted.emptyAction"));
      await pointAndClick(window, ask.getByTestId("confirm-delete-permanently"));
      await expect(window.getByTestId("recently-deleted")).toHaveCount(0);
      expect(await readFile(join(sources, "Harbour costs.md"), "utf8")).toBe(COSTS);
    } finally {
      await app.close();
    }
  });

  // protects=the list of a Document's highlights, its citation details and the tabs do what their words say; fails_when=a comment isn't kept, the exported file lacks it, or a tab command acts on another tab.
  test(`a Document's highlights and citation details, and tabs by command (${language})`, async () => {
    test.setTimeout(150_000);
    const out = join(sources, "Exports");
    await mkdir(out);
    await writeFile(join(sources, "Harbour costs.md"), COSTS);
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, SMALL_LAPTOP.width, SMALL_LAPTOP.height);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await saveNewFilesIn(window, out);
      await interceptOpenExternal(app);
      await addDocuments(window, [join(sources, "Harbour costs.md")]);
      const documentId = await documentIdOf(window, "Harbour costs");
      await (await coreOf(window)).evaluate(async (core, id) => {
        const finance = await core.createLibraryGroup({ name: "Finance", description: "" });
        await core.assignDocumentGroup(id, finance.id);
      }, documentId);

      await openDocumentFromAll(window, "Harbour costs");
      const viewer = window.getByTestId("viewer");
      const words = "A contingency of 4% is held";
      await slideSelect(window, viewer.locator("p").filter({ hasText: words }).first(), words);
      await pointAndClick(window, window.getByTestId("viewer-selection-highlight-yellow"));
      await expect(viewer.locator("[data-annotation-id]").first()).toContainText(words);
      await window.keyboard.press("Escape");
      await pointAndClick(window, viewer.getByTestId("document-file-menu").first());
      await pointAndClick(window, window.getByTestId("document.showAnnotations").first());
      const list = window.getByTestId("annotations-panel");
      const row: Locator = list.getByTestId("annotation-row").first();
      await expect(row).toContainText(words);
      await pointAndClick(window, row.getByTestId("annotation-row-add-note"));
      const field = row.getByTestId("annotation-row-field");
      await expect(field).toBeFocused();
      await window.keyboard.type("Ask for the risk register. 问一下风险登记表。");
      await capture(window, `annotation-comment-${language}`);
      await pointAndClick(window, row.getByTestId("annotation-row-save"));
      await expect(field).toHaveCount(0);
      await expect(row.getByTestId("annotation-note-text")).toContainText("风险登记表");
      await expect(list).toContainText(t("annotations.count.comments.one"));
      const comments = async () =>
        (await coreOf(window)).evaluate(
          async (core, id) => (await core.listAnnotations(id)).map((each) => each.note),
          documentId,
        );
      expect(await comments()).toEqual(["Ask for the risk register. 问一下风险登记表。"]);

      await pointAndClick(window, list.getByTestId("annotations-export"));
      await expect(window.getByTestId("annotation-export-line")).toBeVisible();
      const [exported = ""] = await readdir(out);
      expect(exported).toContain(t("annotations.export.prefix"));
      const file = await readFile(join(out, exported), "utf8").catch(() => "");
      expect(file).toContain("风险登记表");
      expect(file).toContain(words);
      await capture(window, `annotations-exported-${language}`);

      // A Folder's highlights, from ⌘K on its row, become a Note with the quote and the comment.
      const inSidebar = sidebarFolder(window, "Finance").getByTestId("sidebar-folder-open");
      await inSidebar.focus();
      await runCommand(window, "folder.collectAnnotations", t("command.annotations.collectFolder"));
      const collected = window.locator('[data-testid="mind-editor"]:visible').first();
      await expect(collected.locator("blockquote").first()).toContainText(words);
      await expect(collected).toContainText("风险登记表");
      // The line of what was done stands over the export's, not on it.
      const [saved, done] = await Promise.all([
        window.getByTestId("annotation-export-line").boundingBox(),
        window.getByTestId("undo-pill").boundingBox(),
      ]);
      if (!saved || !done) throw new Error("The export's line or the undo line isn't drawn.");
      expect(done.y + done.height).toBeLessThanOrEqual(saved.y);
      await capture(window, `folder-collected-${language}`);
      const beside = window.getByTestId("tab-group").last();
      await pointAndClick(window, beside.getByTestId("tab-close"));
      await expect(window.getByTestId("tab-group")).toHaveCount(1);

      // Cite as: the kind of source changes, is kept, and Undo takes it back.
      const typeNow = async () =>
        (await coreOf(window)).evaluate(
          async (core, id) =>
            (await core.listDocuments()).find((each) => each.id === id)?.reference?.fields.type ??
            null,
          documentId,
        );
      const before = await typeNow();
      // The Note of its highlights has its name too.
      const costs = allItem(window, "Harbour costs").and(window.locator('[data-kind="markdown"]'));
      await openAll(window);
      await fromAllItemMenu(window, costs, "document.citeAs");
      const citing = window.getByTestId("all-cite-as").getByTestId("cite-as");
      const type = citing.getByTestId("reference-type");
      await type.selectOption("report");
      await expect(type).toHaveValue("report");
      await expect.poll(typeNow).toBe("report");
      await capture(window, `cite-as-type-${language}`);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(typeNow).toBe(before);
      await window.keyboard.press("Escape");
      await expect(citing).toHaveCount(0);

      // Eight Notes in tabs: ⌃4 to ⌃8 show the tab at that place, with Alt on Windows and Linux.
      const placeKey = process.platform === "darwin" ? "Control" : "Alt";
      await setWindowSize(app, window, 1440, 800);
      const notes: string[] = [];
      for (let number = 1; number <= 9; number++) {
        notes.push(await writeNote(window, `Note ${number}`, [{ text: `Day ${number}.` }]));
      }
      await window.evaluate(
        async (ids) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          for (const mindId of ids) {
            await core.changeLayout("main", { type: "open", item: { kind: "mind", mindId } });
          }
        },
        notes.slice(0, 8),
      );
      const tabs = window.locator('[role="tab"][data-tab-id]');
      const inFront = window.locator('[role="tab"][data-tab-id][aria-selected="true"]');
      await expect(frontMindName(window)).toHaveText("Note 8");
      for (const place of [4, 6, 7, 8]) {
        const wanted = await tabs.nth(place - 1).getAttribute("data-tab-id");
        await window.keyboard.press(`${placeKey}+${place}`);
        await expect(inFront).toHaveAttribute("data-tab-id", `${wanted}`);
      }
      await capture(window, `tabs-by-key-${language}`);

      // The citation styles' own site opens in the browser, from the foot of the picker.
      await runCommand(window, "mind.citationStyle", t("citationStyle.command"));
      const styles = window.getByTestId("citation-style-picker");
      await pointAndClick(window, styles.getByRole("link", { name: "citationstyles.org" }));
      await expect.poll(() => urlsOpened(app)).toEqual(["https://citationstyles.org/"]);
      await capture(window, `citation-style-foot-${language}`);
      await window.keyboard.press("Escape");
      await expect(styles).toBeHidden();

      // The tabs to the right of the one in front close; those to its left stay.
      await window.keyboard.press(`${placeKey}+4`);
      const kept = await tabs.evaluateAll((all) =>
        all.slice(0, 4).map((tab) => tab.getAttribute("data-tab-id")),
      );
      await runCommand(window, "tab.closeToTheRight", t("command.tab.closeRight"));
      await expect(tabs).toHaveCount(4);
      expect(
        await tabs.evaluateAll((all) => all.map((tab) => tab.getAttribute("data-tab-id"))),
      ).toEqual(kept);

      // A Note, then a Document, selected in All and opened beside it from ⌘K.
      const groups = window.getByTestId("tab-group");
      await openAll(window);
      const toggle = (item: Locator) =>
        item.getByTestId("all-open").click({ modifiers: ["ControlOrMeta"] });
      const note = allItem(window, "Note 9");
      await toggle(costs);
      await toggle(note);
      await runCommand(window, "mind.openBeside", t("command.openBeside"));
      await expect(groups).toHaveCount(2);
      await expect(groups.last().getByTestId("mind-tab")).toHaveText("Note 9");
      await toggle(note);
      await toggle(costs);
      await runCommand(window, "document.openBeside", t("command.openBesideLeft"));
      await expect(groups).toHaveCount(3);
      await expect(groups.first().getByTestId("viewer")).toBeVisible();
      await capture(window, `opened-beside-${language}`);
      await pointAndClick(window, groups.first().getByTestId("tab-close"));
      await expect(groups).toHaveCount(2);

      // Groups of unequal width are made equal.
      const widths = async () =>
        groups.evaluateAll((all) => all.map((group) => group.getBoundingClientRect().width));
      const divider = window.getByTestId("group-divider");
      await dragBy(window, divider, -160);
      const [left = 0, right = 0] = await widths();
      expect(right - left).toBeGreaterThan(100);
      await runCommand(window, "group.equalize", t("command.group.equalize"));
      await expect
        .poll(async () => {
          const [one = 0, two = 0] = await widths();
          return Math.abs(one - two);
        })
        .toBeLessThan(4);

      // A look at a Document is a tab the next look would replace, until it is kept.
      const look = window.locator('[data-testid="document-tab"][data-preview]');
      await writeFile(join(sources, "Tender.txt"), "The tender closes on Friday.\n");
      await addDocuments(window, [join(sources, "Tender.txt")]);
      await openDocumentAt(window, { documentId: await documentIdOf(window, "Tender") });
      await expect(look).toHaveCount(1);
      await window.getByTestId("viewer").getByText("The tender closes on Friday.").click();
      await runCommand(window, "tab.keep", t("command.tab.keep"));
      await expect(look).toHaveCount(0);
      await expect(window.getByTestId("document-tab").filter({ hasText: "Tender" })).toHaveCount(1);
    } finally {
      await app.close();
    }
  });
}
