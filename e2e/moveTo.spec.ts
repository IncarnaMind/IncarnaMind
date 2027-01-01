import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { allItem, openAll, openFromAll } from "./all";
import {
  addDocuments,
  capture,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  leaveText,
  openPageMenu,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  typeWithInputMethod,
} from "./app";

/*
 * Move to… (#1249): the one picker behind it finds a Chinese Folder by its
 * pinyin ("caiwu") and the pinyin's initials ("cw"), as ⌘K does; a name no
 * Folder has is its last row, "New Folder “name”", and Enter makes that Folder
 * and moves the objects into it as one step that one ⌘Z takes back; a name a
 * Folder has never offers one. From an item in All by ⇧⌘M, a Mind's page, a
 * Document's Peek and All's selection, in English and Chinese.
 */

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

const picker = (window: Page) => window.getByTestId("move-to-picker");
const options = (window: Page) => picker(window).getByTestId("move-to-option");
const field = (window: Page) => picker(window).getByTestId("move-to-search");
const undoMessage = (window: Page) => window.getByTestId("undo-message");
/** Puts the focus on an item in All, as a User's arrow keys do. */
async function focusItem(window: Page, name: string): Promise<void> {
  await openAll(window);
  await allItem(window, name).getByTestId("all-open").focus();
}

const folderNames = (window: Page) =>
  window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.getLibrary()).groups.map((group) => group.name);
  });

const folderOfMind = (window: Page, title: string): Promise<string | null> =>
  window.evaluate(async (name) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listMinds()).find((mind) => mind.title === name)?.folderId ?? null;
  }, title);

/** The name of the Folder a Mind is in, or null. */
const folderNameOfMind = (window: Page, title: string): Promise<string | null> =>
  window.evaluate(async (name) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folderId = (await bridge.listMinds()).find((mind) => mind.title === name)?.folderId;
    const { groups } = await bridge.getLibrary();
    return groups.find((group) => group.id === folderId)?.name ?? null;
  }, title);

const folderOfDocument = (window: Page, name: string): Promise<string | null> =>
  window.evaluate(async (documentName) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const document = (await bridge.listDocuments()).find((each) => each.name === documentName);
    if (!document) throw new Error(`No Document named ${documentName}.`);
    const { assignments } = await bridge.getLibrary();
    return assignments.find((each) => each.documentId === document.id)?.groupId ?? null;
  }, name);

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`Move to… finds a Chinese Folder by pinyin and its initials, offers a Folder only for a name none has, and Enter makes it and moves in one ⌘Z (${language}, ${width}px)`, async () => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    for (const name of ["Budget", "Ledger"]) {
      await writeFile(join(sources, `${name}.txt`), `${name} for the harbour project.\n`);
    }
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 760);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await (await coreOf(window)).evaluate(async (core: CoreBridge) => {
        for (const name of ["Finance", "财务"]) {
          await core.createLibraryGroup({ name, description: "" });
        }
        await core.createMind({ title: "Plan" });
      });
      await addDocuments(
        window,
        ["Budget", "Ledger"].map((name) => join(sources, `${name}.txt`)),
      );

      // A Mind, by ⇧⌘M: the pinyin and the initials find 财务, and a new Folder is the last row.
      await focusItem(window, "Plan");
      await window.keyboard.press("ControlOrMeta+Shift+KeyM");
      await expect(field(window)).toBeFocused();
      await expect(options(window)).toHaveText([
        t("library.unsorted"),
        "Finance",
        "财务",
        t("menu.newFolder"),
      ]);
      await window.keyboard.type("caiwu");
      await expect(options(window)).toHaveText(["财务", t("move.newFolder", { name: "caiwu" })]);
      await field(window).fill("cw");
      await expect(options(window)).toHaveText(["财务", t("move.newFolder", { name: "cw" })]);
      // A name a Folder has, in any case, or a row's own name, never offers a new Folder.
      await field(window).fill("finance");
      await expect(options(window)).toHaveText(["Finance"]);
      await field(window).fill("财务");
      await expect(options(window)).toHaveText(["财务"]);
      await field(window).fill(t("library.unsorted"));
      await expect(options(window)).toHaveText([t("library.unsorted")]);
      // A Chinese name typed through an input method: Enter while it composes creates nothing, and
      // the next Enter makes the Folder.
      await field(window).fill("");
      await typeWithInputMethod(window, field(window), "年报");
      await expect(picker(window)).toBeHidden();
      await expect.poll(() => folderNameOfMind(window, "Plan")).toBe("年报");
      await expect(undoMessage(window)).toHaveText(
        t("folder.made.one", { name: "年报", item: "Plan" }),
      );
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await folderNames(window)).includes("年报")).toBe(false);
      // A name none has: the only row, last; Enter makes it and moves the Mind in.
      await focusItem(window, "Plan");
      await window.keyboard.press("ControlOrMeta+Shift+KeyM");
      await expect(field(window)).toBeFocused();
      await field(window).fill("Harbour");
      await expect(options(window)).toHaveText([t("move.newFolder", { name: "Harbour" })]);
      await window.keyboard.press("Enter");
      await expect(picker(window)).toBeHidden();
      await expect.poll(() => folderNameOfMind(window, "Plan")).toBe("Harbour");
      await expect(undoMessage(window)).toHaveText(
        t("folder.made.one", { name: "Harbour", item: "Plan" }),
      );
      expect(await folderNames(window)).toContain("Harbour");
      expect((await folderNames(window)).filter((name) => name === "Harbour")).toHaveLength(1);
      expect(await folderOfMind(window, "Plan")).not.toBeNull();
      // One ⌘Z takes both back: the move, and the Folder.
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await folderNames(window)).includes("Harbour")).toBe(false);
      expect(await folderOfMind(window, "Plan")).toBeNull();
      // ⇧⌘Z does both again, and one ⌘Z takes them again.
      await window.keyboard.press("ControlOrMeta+Shift+z");
      await expect.poll(() => folderNameOfMind(window, "Plan")).toBe("Harbour");
      expect(await folderOfMind(window, "Plan")).not.toBeNull();
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await folderNames(window)).includes("Harbour")).toBe(false);
      expect(await folderOfMind(window, "Plan")).toBeNull();

      // A Mind's page, from its ⋮: the same picker, and its create row makes the Folder with the Mind.
      await openFromAll(window, "Plan");
      const pageMenu = await openPageMenu(window);
      await pointAndClick(window, pageMenu.getByTestId("mind.moveTo"));
      await expect(field(window)).toBeFocused();
      await window.keyboard.type("caiwu");
      await expect(options(window)).toHaveText(["财务", t("move.newFolder", { name: "caiwu" })]);
      await field(window).fill("Boardpack");
      await expect(options(window)).toHaveText([t("move.newFolder", { name: "Boardpack" })]);
      await window.keyboard.press("Enter");
      await expect(undoMessage(window)).toHaveText(
        t("folder.made.one", { name: "Boardpack", item: "Plan" }),
      );
      expect(await folderOfMind(window, "Plan")).not.toBeNull();
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await folderNames(window)).includes("Boardpack")).toBe(false);
      expect(await folderOfMind(window, "Plan")).toBeNull();

      // All's selection: pinyin again, then a name none has makes one Folder for both. Plan,
      // opened from All, is still selected there until Escape.
      await focusItem(window, "Budget");
      await window.keyboard.press("Escape");
      for (const name of ["Budget", "Ledger"]) {
        await pointAndClick(window, allItem(window, name).getByTestId("all-open"), {
          modifiers: ["ControlOrMeta"],
        });
      }
      const bar = window.getByTestId("all-selection");
      await expect(bar.getByRole("status")).toHaveText(t("all.selected", { count: "2" }));
      await pointAndClick(window, bar.getByTestId("all-selection-move"));
      await expect(field(window)).toBeFocused();
      await window.keyboard.type("caiwu");
      await expect(options(window)).toHaveText(["财务", t("move.newFolder", { name: "caiwu" })]);
      await field(window).fill("Ledger box");
      await expect(options(window)).toHaveText([t("move.newFolder", { name: "Ledger box" })]);
      await window.keyboard.press("Enter");
      await expect(undoMessage(window)).toHaveText(
        t("folder.made.documents", { name: "Ledger box", count: 2 }),
      );
      expect(await folderOfDocument(window, "Budget")).not.toBeNull();
      expect(await folderOfDocument(window, "Ledger")).not.toBeNull();
      await leaveText(window);
      await window.keyboard.press("ControlOrMeta+z");
      // The Undo reaches the core after the key: wait for the Folder it takes away, then read.
      await expect.poll(async () => (await folderNames(window)).includes("Ledger box")).toBe(false);
      expect(await folderOfDocument(window, "Budget")).toBeNull();
      expect(await folderOfDocument(window, "Ledger")).toBeNull();

      // A Document's Peek: the picker there offers the create row too, and one ⌘Z takes it back.
      await window.keyboard.press("Escape");
      await focusItem(window, "Budget");
      await window.keyboard.press("Space");
      const peek = window.getByTestId("peek");
      await expect(peek).toBeVisible();
      const peekFolder = peek.getByTestId("peek-folder");
      await window.keyboard.press("Tab");
      await expect(peekFolder.getByRole("button")).toBeFocused();
      await window.keyboard.press("Enter");
      await expect(field(window)).toBeFocused();
      await window.keyboard.type("caiwu");
      await expect(options(window)).toHaveText(["财务", t("move.newFolder", { name: "caiwu" })]);
      await field(window).fill("Tidebox");
      await expect(options(window)).toHaveText([t("move.newFolder", { name: "Tidebox" })]);
      await window.keyboard.press("Enter");
      await expect(peekFolder).toHaveText("Tidebox");
      await expect(undoMessage(window)).toHaveText(
        t("folder.made.one", { name: "Tidebox", item: "Budget" }),
      );
      await window.keyboard.press("ControlOrMeta+z");
      await expect(peekFolder).toHaveText(t("library.unsorted"));
      expect(await folderNames(window)).not.toContain("Tidebox");
      await window.keyboard.press("Escape");
      await expect(peek).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`Move to… finds a Chinese Folder by either reading of a character (#1416, ${language}, ${width}px)`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 760);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await (await coreOf(window)).evaluate(async (core: CoreBridge) => {
        await core.createLibraryGroup({ name: "重命名", description: "" });
        await core.createMind({ title: "Plan" });
      });

      await focusItem(window, "Plan");
      await window.keyboard.press("ControlOrMeta+Shift+KeyM");
      await expect(field(window)).toBeFocused();
      for (const typed of ["chongming", "chongmingming", "cmm", "zhongming"]) {
        await field(window).fill(typed);
        await expect(options(window).first()).toHaveText("重命名");
      }
      await window.keyboard.press("Enter");
      await expect.poll(() => folderOfMind(window, "Plan")).not.toBeNull();
    } finally {
      await app.close();
    }
  });
}

test("Move to… indents icon and name together, caps indent after depth 4, and keeps the full title", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 900, 700);
    await dismissChatSetup(window);
    const names = [
      "Depth 0 Root Folder",
      "Depth 1 Subfolder",
      "Depth 2 Subfolder",
      "Depth 3 Subfolder",
      "Depth 4 Capped Level",
      "Depth 5 Very Long Folder Name That Truncates",
      "Depth 6 Even Deeper Folder Name",
      "Depth 7 Deepest Folder Name",
    ];
    await (await coreOf(window)).evaluate(async (core: CoreBridge, folderNames) => {
      let parentId: string | undefined;
      for (const name of folderNames) {
        const group = await core.createLibraryGroup({
          name,
          description: "",
          ...(parentId && { parentId }),
        });
        parentId = group.id;
      }
      await core.createMind({ title: "Nested note" });
    }, names);

    await focusItem(window, "Nested note");
    await window.keyboard.press("ControlOrMeta+Shift+KeyM");
    await expect(field(window)).toBeFocused();
    await capture(window, "move-to-deep-after");

    const measured = await picker(window).evaluate((el, expectedNames) => {
      const rows = [...el.querySelectorAll<HTMLElement>('[data-testid="move-to-option"]')];
      return expectedNames.map((name) => {
        const row = rows.find(
          (each) =>
            each.querySelector('[data-testid="move-to-option-label"]')?.textContent === name,
        );
        const icon = row?.querySelector("svg")?.getBoundingClientRect();
        const label = row?.querySelector<HTMLElement>('[data-testid="move-to-option-label"]');
        const labelBox = label?.getBoundingClientRect();
        return {
          name,
          iconX: icon?.x ?? -1,
          gap: icon && labelBox ? labelBox.x - icon.right : -1,
          title: label?.getAttribute("title") ?? null,
        };
      });
    }, names);

    // Icon and name move together (constant gap) across every depth, and keep the title tooltip.
    const baseGap = measured[0]?.gap ?? -1;
    expect(baseGap).toBeGreaterThanOrEqual(4);
    expect(baseGap).toBeLessThanOrEqual(16);
    for (const row of measured) {
      expect(row.title).toBe(row.name);
      expect(Math.abs(row.gap - baseGap)).toBeLessThanOrEqual(1);
    }
    // Indent increases from depth 0 through depth 4, then stops growing for depths 5..7.
    for (let depth = 1; depth <= 4; depth++) {
      expect(measured[depth]?.iconX).toBeGreaterThan((measured[depth - 1]?.iconX ?? 0) + 12);
    }
    for (let depth = 5; depth < measured.length; depth++) {
      expect(
        Math.abs((measured[depth]?.iconX ?? 0) - (measured[4]?.iconX ?? 0)),
      ).toBeLessThanOrEqual(1);
    }
  } finally {
    await app.close();
  }
});
