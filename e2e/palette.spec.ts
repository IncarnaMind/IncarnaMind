import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  allItemByKey,
  documentInAll,
  documentsInAll,
  openAll,
  openDocumentFromAll,
  openFolderInAll,
} from "./all";
import {
  addDocuments,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  frontMindName,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/**
 * ⌘K: names, the registry's commands, and the words inside Minds and
 * Documents, by keyboard and from the sidebar's Search.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const palette = (window: Page) => window.getByTestId("palette");
const group = (window: Page, id: string) =>
  palette(window).locator(`[data-testid="palette-group"][data-group="${id}"]`);

async function openPalette(window: Page) {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(palette(window)).toBeVisible();
  await expect(window.getByTestId("palette-search")).toBeFocused();
}

/** A new Mind with these lines, named by its first. */
async function writeMind(window: Page, lines: string[]) {
  await newMind(window);
  await enterContent(window);
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(line);
  }
}

/** Whether the focus is in a Mind's text. */
const focusInNote = (window: Page) =>
  window.evaluate(() => document.activeElement?.closest(".ProseMirror") !== null);

test("a word only inside a Mind is found, and so is a Chinese word, and Enter opens the Mind at it", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 660);
  await dismissChatSetup(window);
  await writeMind(window, [
    "Supplier review",
    "The pilot boarded near Rotterdam at dawn.",
    "本季度的财务报表显示利润增长。",
  ]);
  await writeMind(window, ["Stand-up notes", "Leeds account handover."]);

  await openPalette(window);
  await window.keyboard.type("Rotterdam");
  const notes = group(window, "notes");
  await expect(notes.getByTestId("palette-item")).toHaveCount(1);
  await expect(notes).toContainText("Supplier review");
  await expect(notes.locator("b")).toHaveText("Rotterdam");
  // Nothing is named so: names come first, and there are none.
  await expect(group(window, "minds")).toHaveCount(0);

  // Opened from the other Mind: Enter shows this one, its name in the front tab.
  await window.keyboard.press("Enter");
  await expect(palette(window)).toBeHidden();
  await expect(frontMindName(window)).toHaveText("Supplier review");
  await expect.poll(() => focusInNote(window)).toBe(true);
  // The cursor is in the line the words were found in, and the matched words are marked there.
  await expect
    .poll(() =>
      window.evaluate(() => {
        const node = document.getSelection()?.anchorNode;
        const block = (node instanceof Element ? node : node?.parentElement)?.closest("p");
        return block?.textContent ?? node?.textContent ?? "";
      }),
    )
    .toContain("Rotterdam");
  await expect(window.locator(".ProseMirror .find-match--current")).toHaveText("Rotterdam");

  await openPalette(window);
  await window.keyboard.type("财务");
  await expect(group(window, "notes")).toContainText("Supplier review");
  await expect(group(window, "notes")).not.toContainText("Stand-up notes");
});

test("the words inside a Mind are found as soon as they are typed", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 660);
  await dismissChatSetup(window);
  await writeMind(window, ["Harbour log", "Tides in Bergen"]);

  await openPalette(window);
  await window.keyboard.type("Bergen");
  await expect(group(window, "notes")).toContainText("Harbour log");
  await window.keyboard.press("Escape");
  await expect(palette(window)).toBeHidden();
  await expect.poll(() => focusInNote(window)).toBe(true);

  // Typing on where the cursor was, then searching at once.
  await window.keyboard.type(" and the moon over Ålesund");
  await openPalette(window);
  await window.keyboard.type("alesund");
  await expect(group(window, "notes")).toContainText("Harbour log");
  await expect(group(window, "notes").locator("b")).toHaveText("Ålesund");
});

test("a press outside closes ⌘K without acting on what is under it, and one inside it doesn't", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 660);
    await dismissChatSetup(window);
    await writeMind(window, ["Harbour log", "Tides in Bergen"]);

    await openPalette(window);
    // Inside: the press lands in the field and the palette stays.
    await window.getByTestId("palette-search").click();
    await window.keyboard.type("Bergen");
    await expect(palette(window)).toBeVisible();
    await expect(group(window, "notes")).toContainText("Harbour log");

    // Outside, clear of the palette: it closes and the focus goes back to the Note, as before.
    const box = await palette(window).boundingBox();
    if (!box) throw new Error("The palette isn't on the page.");
    expect(box.x).toBeGreaterThan(24);
    await window.mouse.click(box.x - 24, box.y + box.height / 2);
    await expect(palette(window)).toBeHidden();
    await expect.poll(() => focusInNote(window)).toBe(true);

    // Outside, over the sidebar's Search, which would open ⌘K itself: the press only closes it.
    await openPalette(window);
    const search = window.getByTestId("sidebar-search");
    const searchBox = await search.boundingBox();
    if (!searchBox) throw new Error("The sidebar's Search isn't on the page.");
    await window.mouse.click(searchBox.x + searchBox.width / 2, searchBox.y + searchBox.height / 2);
    await expect(palette(window)).toBeHidden();
    // It stays closed: the Search under the palette never opened it.
    await window.evaluate(
      () =>
        new Promise<void>((drawn) =>
          requestAnimationFrame(() => requestAnimationFrame(() => drawn())),
        ),
    );
    await expect(palette(window)).toBeHidden();
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`⌘K appears at once with the popover depth and no scrim, in ${language === "en" ? "English" : "Chinese"}`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1280, 760);
      await dismissChatSetup(window);
      await writeMind(window, ["Harbour log", "Tides in Bergen at dawn"]);
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.updateSettings({ device: { motion: "on" } });
      });
      await window.waitForFunction(() => document.documentElement.dataset.motion === "on");
      await setLanguage(window, language);

      // The opacity the palette has the moment it is in the page, before its first paint.
      await window.evaluate(() => {
        const holder = globalThis as unknown as { arrival: string[] };
        holder.arrival = [];
        new MutationObserver(() => {
          if (holder.arrival.length > 0) return;
          const element = document.querySelector('[data-testid="palette"]');
          if (element) holder.arrival.push(getComputedStyle(element).opacity);
        }).observe(document.body, { childList: true, subtree: true });
      });
      await window.keyboard.press("ControlOrMeta+k");
      await expect(palette(window)).toBeVisible();
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await expect(window.getByTestId("palette-search")).toHaveAttribute(
        "placeholder",
        language === "en" ? /^Search/ : /^搜索/,
      );
      // No fade-in: it is at full opacity in the first frame it is in.
      expect(
        await window.evaluate(() => (globalThis as unknown as { arrival: string[] }).arrival[0]),
      ).toBe("1");
      const look = await palette(window).evaluate((element) => ({
        backdrop: getComputedStyle(element, "::backdrop").backgroundColor,
        shadow: getComputedStyle(element).boxShadow,
      }));
      // The popover's depth, and no scrim over the Note.
      expect(look.shadow).toContain("12px 32px");
      expect(look.shadow).not.toContain("24px 64px");
      expect(look.backdrop).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);

      await window.keyboard.press("Escape");
      await expect(palette(window)).toBeHidden();
      await expect.poll(() => focusInNote(window)).toBe(true);
    } finally {
      await app.close();
    }
  });
}

test("names, commands and the words in Documents, all by keyboard; Esc closes and gives the focus back", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 660);
  await dismissChatSetup(window);
  const sources = join(dataDir, "sources");
  await mkdir(sources);
  const msa = join(sources, "Aldermoor MSA.txt");
  await writeFile(msa, "Either party may end this contract on ninety days' written notice.");
  await addDocuments(window, [msa]);
  await writeMind(window, ["Stand-up notes"]);
  await writeMind(window, ["Contract checklist"]);

  // From the sidebar's Search, by keyboard: the row takes the focus back.
  const search = window.getByTestId("sidebar-search");
  await expect(search).toContainText(/⌘K|Ctrl\+K/);
  await search.focus();
  await window.keyboard.press("Enter");
  await expect(palette(window)).toBeVisible();
  // Nothing typed: the Minds edited last, but not the one in front, then the few actions on top.
  await expect(group(window, "recent")).toContainText("Stand-up notes");
  await expect(group(window, "recent")).not.toContainText("Contract checklist");
  await expect(group(window, "actions")).toBeVisible();
  await window.keyboard.press("Escape");
  await expect(palette(window)).toBeHidden();
  await expect(search).toBeFocused();

  // ⌘K again closes it.
  await openPalette(window);
  await window.keyboard.press("ControlOrMeta+k");
  await expect(palette(window)).toBeHidden();

  // ⌘↵ opens a Document in a tab of its own, beside the Mind's in its group.
  await openPalette(window);
  await window.keyboard.type("aldermoor");
  await expect(group(window, "documents")).toContainText("Aldermoor MSA");
  await window.keyboard.press("ControlOrMeta+Enter");
  await expect(palette(window)).toBeHidden();
  const groups = window.getByTestId("tab-group");
  await expect(groups).toHaveCount(1);
  await expect(groups.first().getByTestId("document-tab")).toHaveAttribute("aria-selected", "true");

  await openPalette(window);
  await window.keyboard.type("contract");
  await expect(group(window, "minds")).toContainText("Contract checklist");
  await expect(group(window, "documentText")).toContainText("Aldermoor MSA");
  await expect(group(window, "documentText").locator("b")).toHaveText("contract");
  // ↓ moves through every group in order, and wraps.
  const items = palette(window).getByTestId("palette-item");
  await expect(items.first()).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("ArrowUp");
  await expect(items.last()).toHaveAttribute("aria-selected", "true");
  await window.keyboard.press("Enter");
  await expect(palette(window)).toBeHidden();
  await expect(window.getByTestId("viewer-title")).toHaveText("Aldermoor MSA");

  // ">" for actions only, as in VS Code: a command from the registry, Settings at a page.
  await openPalette(window);
  await window.keyboard.type("> settings models");
  await expect(palette(window).getByTestId("palette-group")).toHaveCount(1);
  const action = group(window, "actions").getByTestId("palette-item").first();
  // Settings › AI holds what Models did (#2835), and that name still finds it.
  await expect(action).toContainText("Settings: AI");
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("settings-page-title")).toHaveText("AI");
});

test("an empty Library offers its actions, and with nothing found it says so, in English and in Chinese, at a narrow and a wide window", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await openPalette(window);
  await expect(group(window, "recent")).toHaveCount(0);
  await expect(group(window, "actions").getByTestId("palette-item").first()).toBeVisible();
  await window.keyboard.type("tides");
  await expect(window.getByTestId("palette-empty")).toHaveText("No matches in names or text");
  await window.keyboard.press("Escape");

  await writeMind(window, ["Tides in Bergen"]);

  for (const width of [900, 1600]) {
    await setWindowSize(app, window, width, 660);
    await openPalette(window);
    await window.keyboard.type("zqxjv");
    await expect(window.getByTestId("palette-empty")).toHaveText("No matches in names or text");
    const box = await palette(window).boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
    await window.keyboard.press("Escape");
  }

  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ user: { language: "zh-CN" } });
  });
  await expect(window.getByTestId("sidebar-search")).toContainText("搜索");
  await openPalette(window);
  await window.keyboard.type("zqxjv");
  await expect(window.getByTestId("palette-empty")).toHaveText("名称和内容中都没有匹配项");
});

test("an action run from ⌘K is taken back with Undo", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 660);
  await dismissChatSetup(window);
  await writeMind(window, ["Tides in Bergen"]);

  await openPalette(window);
  await window.keyboard.type("citation style");
  const action = group(window, "actions").getByTestId("palette-item").first();
  await expect(action).toContainText("Citation style…");
  await window.keyboard.press("Enter");
  const picker = window.getByTestId("citation-style-picker");
  await expect(picker.getByTestId("citation-style-search")).toBeFocused();
  await window.keyboard.type("ieee");
  await expect(picker.getByTestId("citation-style-option-label").first()).toHaveText("IEEE");
  await window.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(window.getByTestId("undo-message")).toContainText("IEEE");

  await pointAndClick(window, window.getByTestId("undo-action"));
  await openPalette(window);
  await window.keyboard.type("citation style");
  await window.keyboard.press("Enter");
  const current = window.locator('[data-testid="citation-style-option"][data-current="true"]');
  await expect(current).toHaveCount(1);
  await expect(current.getByTestId("citation-style-option-label")).not.toHaveText("IEEE");
});

/** Where the caret is: the text of the node it is in, and its offset there. */
const caret = (window: Page) =>
  window.evaluate(() => {
    const selection = document.getSelection();
    return {
      text: selection?.anchorNode?.textContent ?? "",
      offset: selection?.anchorOffset ?? -1,
      collapsed: selection?.isCollapsed ?? false,
    };
  });

test("⌘K in the note: with the caret it opens, and Esc puts the caret back; with text selected it edits the link", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 660);
  await dismissChatSetup(window);
  await writeMind(window, ["Harbour log", "Tides in Bergen at dawn"]);
  for (let step = 0; step < 8; step++) await window.keyboard.press("ArrowLeft");
  // ProseMirror takes in a caret the arrows moved on selectionchange, after the keys.
  await window.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const before = await caret(window);
  expect(before).toMatchObject({ text: "Tides in Bergen at dawn", collapsed: true });

  await window.keyboard.press("ControlOrMeta+k");
  await expect(palette(window)).toBeVisible();
  await window.keyboard.press("Escape");
  await expect(palette(window)).toBeHidden();
  await expect.poll(() => focusInNote(window)).toBe(true);
  expect(await caret(window)).toEqual(before);
  await window.keyboard.type("X");
  const line = window.locator(".ProseMirror p").filter({ hasText: "Tides in" });
  await expect(line).toHaveText("Tides in BergenX at dawn");

  await slideSelect(window, line, "Bergen");
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("link-field")).toBeFocused();
  await expect(palette(window)).toBeHidden();
});

test("finds every kind by name, a Chinese name by its pinyin, and a name with a typo", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  const sources = join(dataDir, "sources");
  await mkdir(sources);
  const files = [join(sources, "合同.txt"), join(sources, "Rate card.txt")];
  await writeFile(files[0] ?? "", "试用期结束后，合同的通知期为三十天。");
  await writeFile(files[1] ?? "", "Cold-chain rates by carrier.");
  await addDocuments(window, files);
  await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.createLibraryGroup({ name: "财务", description: "" });
  });
  await writeMind(window, ["Contract checklist"]);

  const finds = async (query: string, id: string, name: string) => {
    await openPalette(window);
    await window.keyboard.type(query);
    await expect(group(window, id).getByTestId("palette-item").first()).toContainText(name);
    await window.keyboard.press("Escape");
    await expect(palette(window)).toBeHidden();
  };
  await finds("caiwu", "folders", "财务");
  await finds("cw", "folders", "财务");
  await finds("hetong", "documents", "合同");
  await finds("contarct", "minds", "Contract checklist");
  await finds("rate card", "documents", "Rate card");
  await app.close();
});

test("runs a command on the Documents selected in All, taken back with Undo", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  const sources = join(dataDir, "sources");
  await mkdir(sources);
  const files = ["Alpha.txt", "Beta.txt", "Gamma.txt"].map((name) => join(sources, name));
  for (const file of files) await writeFile(file, `Notes in ${file}.`);
  await addDocuments(window, files);
  await openAll(window);
  const rows = documentsInAll(window);
  await expect(rows).toHaveCount(3);
  await pointAndClick(window, documentInAll(window, "Alpha").getByTestId("all-open"), {
    modifiers: ["ControlOrMeta"],
  });
  await pointAndClick(window, documentInAll(window, "Gamma").getByTestId("all-open"), {
    modifiers: ["ControlOrMeta"],
  });
  await expect(window.getByTestId("all-selection").getByRole("status")).toHaveText("2 selected");

  await openPalette(window);
  await window.keyboard.type("delete");
  const action = group(window, "actions").getByTestId("palette-item").first();
  await expect(action).toContainText("Delete 2 Documents");
  await window.keyboard.press("Enter");
  await expect(rows).toHaveCount(1);
  await pointAndClick(window, window.getByTestId("undo-action"));
  await expect(rows).toHaveCount(3);
});

test("in ⌘K, mind.check says what it checks in English and Chinese", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await writeMind(window, ["Harbours publish the times of high water every year."]);
  const row = (key: string) => palette(window).locator(`[data-key="command:${key}"]`);

  await openPalette(window);
  await window.keyboard.type("check");
  await expect(row("mind.check").getByTestId("palette-purpose")).toHaveText(
    "Checks this note’s Citations, sentences and figures against your Documents, and contradictions in its Folder",
  );
  await window.keyboard.press("Escape");
  await expect(palette(window)).toBeHidden();

  await setLanguage(window, "zh-CN");
  await openPalette(window);
  await window.keyboard.type("核对");
  await expect(row("mind.check").getByTestId("palette-purpose")).toHaveText(
    "对照文档核对这篇笔记的引用、句子和数字，以及文件夹中的矛盾",
  );
  await app.close();
});

/** What ⌘K lists for each kind in focus whatever else is in the registry: the rest is read from its ">" list. */
const OFFERED = {
  mind: ["mind.moveTo", "mind.rename", "mind.exportMenu"],
  document: ["document.moveTo", "document.rename"],
  folder: ["folder.rename", "folder.moveTo"],
} as const;

/** Offered whatever is in focus, and found by name too (#1245, #1190). */
const EVERYWHERE = [
  "documents.add",
  "linkedFolder.add",
  "language.switch",
  "library.open",
] as const;

/** The name a command goes by in the open list, without what it acts on. */
const nameInList = (window: Page, id: string) =>
  palette(window).locator(`[data-key="command:${id}"] .truncate`).first();

test.describe("every command is found by its name, for the object in focus, and the empty state is short", () => {
  for (const language of ["en", "zh-CN"] as const) {
    test(`in ${language === "en" ? "English" : "Chinese"}`, async () => {
      test.setTimeout(300_000);
      const { app, window } = await launchApp(dataDir);
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      const sources = join(dataDir, "sources");
      await mkdir(sources);
      const inFolder = join(sources, "Tides.txt");
      const loose = join(sources, "Loose.txt");
      await writeFile(inFolder, "Neap tides are the smallest of the month.\n");
      await writeFile(loose, "Some loose words.\n");
      await addDocuments(window, [inFolder, loose]);
      const ids = await (await coreOf(window)).evaluate(async (core: CoreBridge) => {
        const mind = await core.createMind({ title: "Shortlist" });
        const folder = await core.createLibraryGroup({ name: "Finance", description: "" });
        const documents = await core.listDocuments();
        const tides = documents.find((each) => each.name.startsWith("Tides"));
        const free = documents.find((each) => each.name.startsWith("Loose"));
        if (tides) await core.assignDocumentGroup(tides.id, folder.id);
        return { mind: mind.id, folder: folder.id, document: free?.id ?? "" };
      });
      await setLanguage(window, language);

      // A Note and a Document as items of All, and a Folder as the line of the Folder All shows.
      const row = async (kind: keyof typeof OFFERED) => {
        if (kind !== "folder") {
          await openAll(window);
          return allItemByKey(window, `${kind}:${ids[kind]}`).getByTestId("all-open");
        }
        return (await openFolderInAll(window, "Finance")).getByTestId("folder-menu");
      };

      for (const kind of ["mind", "document", "folder"] as const) {
        await (await row(kind)).focus();
        await openPalette(window);
        // Nothing typed: Recent, then six actions at most, in the menus' order.
        await expect(group(window, "actions")).toBeVisible();
        const first = await group(window, "actions").getByTestId("palette-item").count();
        expect(first).toBeGreaterThan(0);
        expect(first).toBeLessThanOrEqual(6);
        await window.keyboard.type(">");
        // Every action there is for it, each found by typing its own name.
        const offered = await palette(window)
          .locator('[data-key^="command:"]')
          .evaluateAll((items) =>
            items.map((item) => item.getAttribute("data-key")?.slice(8) ?? ""),
          );
        expect(offered).toEqual(expect.arrayContaining([...OFFERED[kind], ...EVERYWHERE]));
        for (const id of offered) {
          const listed = nameInList(window, id);
          await expect(listed, `${id} is offered for a ${kind} in focus`).toBeVisible();
          const name = ((await listed.textContent()) ?? "").replace(/…$/, "");
          await window.keyboard.press("ControlOrMeta+a");
          await window.keyboard.type(name);
          await expect(
            group(window, "actions").locator(`[data-key="command:${id}"]`),
            `${name} finds ${id}`,
          ).toBeVisible();
          await window.keyboard.press("ControlOrMeta+a");
          await window.keyboard.type(">");
        }
        await window.keyboard.press("Escape");
        await expect(palette(window)).toBeHidden();
      }
    });
  }
});

test("a word is never matched across words, and a name read two ways is found by either (#1372, #1416)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await (await coreOf(window)).evaluate(async (core) => {
    await core.createMind({ title: "重命名" });
  });

  await openPalette(window);
  // The action is offered by its own name, so the failure is the match, not a missing command.
  await window.keyboard.type("> remove the examples");
  await expect(group(window, "actions")).toContainText("Remove the examples");
  // "theexam" would only match "the examples" read across its space: nothing is highlighted, and
  // the row says so.
  await window.keyboard.press("ControlOrMeta+a");
  await window.keyboard.type("> theexam");
  await expect(window.getByTestId("palette-empty")).toHaveText("No actions match");
  await expect(palette(window).getByTestId("palette-item")).toHaveCount(0);

  // 重命名 is found by the reading people say ("chong") and by the collation's ("zhong").
  for (const typed of ["chongming", "zhongming"]) {
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.type(typed);
    await expect(group(window, "minds")).toContainText("重命名");
  }
  await app.close();
});

test("Interface language: 中文 switches the interface at once, and the Chinese one switches back", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);

  await openPalette(window);
  await window.keyboard.type("interface language");
  await expect(group(window, "actions").getByTestId("palette-item").first()).toContainText(
    "Interface language: 中文",
  );
  await window.keyboard.press("Enter");
  await expect(palette(window)).toBeHidden();
  await expect(window.getByTestId("sidebar")).toContainText("设置");

  await openPalette(window);
  await expect(window.getByTestId("palette-search")).toHaveAttribute("placeholder", /^搜索/);
  await window.keyboard.type("yuyan");
  await expect(group(window, "actions").getByTestId("palette-item").first()).toContainText(
    "界面语言：English",
  );
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("sidebar")).toContainText("Settings");
  await app.close();
});

test("Add Documents… and Link a folder… are found by name, and an empty ⌘K shows Export… and the keys of Move to… and Rename", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 760);
  await dismissChatSetup(window);
  await writeMind(window, ["Supplier review"]);

  await openPalette(window);
  await window.keyboard.type("add documents");
  await expect(
    group(window, "actions").locator('[data-key="command:documents.add"]'),
  ).toBeVisible();
  await window.keyboard.press("ControlOrMeta+a");
  await window.keyboard.type("link a folder");
  await expect(
    group(window, "actions").locator('[data-key="command:linkedFolder.add"]'),
  ).toBeVisible();
  await window.keyboard.press("Escape");

  // With a Mind in front, the empty list leads with Export… after Check, and Rename shows F2.
  await openPalette(window);
  const keys = group(window, "actions").locator('[data-testid="palette-item"]');
  await expect(keys.locator("xpath=.").filter({ hasText: "Export…" })).toBeVisible();
  const rename = group(window, "actions").locator('[data-key="command:mind.rename"]');
  await expect(rename).toContainText("F2");
  await app.close();
});

test("Rename and Move to… run from ⌘K on the Mind or Document in front, and on a row in focus", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  const sources = join(dataDir, "sources");
  await mkdir(sources);
  const file = join(sources, "Tides.txt");
  await writeFile(file, "Neap tides are the smallest of the month.\n");
  await addDocuments(window, [file]);
  await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.createLibraryGroup({ name: "Finance", description: "" });
  });
  await writeMind(window, ["Supplier review", "Pilots board near Rotterdam."]);

  // The Mind in front, with the caret in its text: Rename edits its tab.
  await openPalette(window);
  await window.keyboard.type("rename");
  await expect(group(window, "actions").locator('[data-key="command:mind.rename"]')).toBeVisible();
  await expect(group(window, "actions").locator('[data-key="command:tab.rename"]')).toHaveCount(0);
  await window.keyboard.press("Enter");
  const field = window.locator("input:focus");
  await expect(field).toBeFocused();
  await window.keyboard.type("Supplier shortlist");
  await window.keyboard.press("Enter");
  await expect(frontMindName(window)).toHaveText("Supplier shortlist");

  // Move to… opens the Folder picker; choosing Finance files the Mind there.
  await openPalette(window);
  await window.keyboard.type("move to");
  await expect(group(window, "actions").locator('[data-key="command:mind.moveTo"]')).toBeVisible();
  await window.keyboard.press("Enter");
  const picker = window.locator('[data-testid="move-to-picker"]:visible');
  await expect(picker).toBeVisible();
  await window.keyboard.type("finance");
  await window.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(window.getByTestId("undo-message")).toContainText("Finance");

  // A Document in front: Move to… opens the Folder picker.
  await openDocumentFromAll(window, /./);
  await expect(window.getByTestId("viewer-header")).toBeVisible();
  await openPalette(window);
  await window.keyboard.type("move to");
  await window.keyboard.press("Enter");
  await expect(picker).toBeVisible();
  await window.keyboard.press("Escape");
});

// protects=words remembered about a file find it when no file holds them all, only then, and Enter opens it (#5129); fails_when=⌘K says there are no matches, lists closest matches beside real ones, or opens something else.
test("a sentence about a file finds the closest matches, where nothing holds every word", async () => {
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1280, 660);
  await dismissChatSetup(window);
  const report = join(dataDir, "November report.md");
  const other = join(dataDir, "Travel.md");
  await writeFile(
    report,
    "Prepared for Lin. Revenue was flat, and the fee came to 41,250 euros.\n",
  );
  await writeFile(other, "The report on trains is late.\n");
  await addDocuments(window, [report, other]);
  await writeMind(window, ["Team lunch", "Lin brings the cake."]);

  await openPalette(window);
  await window.keyboard.type("the report I sent Lin in November about pricing");
  const closest = group(window, "closest");
  await expect(closest).toContainText("Closest matches");
  await expect(closest.getByTestId("palette-item")).toHaveCount(1);
  await expect(closest).toContainText("November report");
  await expect(closest).toContainText("Prepared for Lin");

  await window.getByTestId("palette-search").fill("revenue Lin");
  await expect(group(window, "documentText")).toContainText("November report");
  await expect(closest).toHaveCount(0);

  await window.getByTestId("palette-search").fill("41250");
  await expect(group(window, "documentText").locator("b")).toHaveText("41,250");

  await window.getByTestId("palette-search").fill("November pricing for Lin");
  await expect(closest.getByTestId("palette-item")).toHaveCount(1);
  await window.keyboard.press("Enter");
  await expect(palette(window)).toBeHidden();
  await expect(window.getByTestId("viewer-title")).toHaveText("November report");
});
