import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge, SearchScope } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  allItemByKey,
  fromFolderMenu,
  openAll,
  openFolderInAll,
  openFromAllByKey,
  showAllAs,
} from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectHomeInFront,
  expectReadyDocuments,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

const STILLS_DIR = process.env.INCARNAMIND_STILLS_DIR;

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

async function setTheme(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(
    (theme) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: theme },
      }),
    appearance,
  );
  await expect
    .poll(() =>
      window.evaluate(() => document.documentElement.getAttribute("data-theme") ?? "light"),
    )
    .toBe(appearance);
}

async function seedLibraryAndTickedAi(window: Page): Promise<{
  folderId: string;
  docIds: string[];
}> {
  const names = [
    "Q1 Harbour Operations Report.md",
    "Q2 Container Throughput Summary.md",
    "Q3 Pilotage Safety Review.md",
    "Q4 Berth Maintenance Schedule.md",
    "Annual Environmental Compliance Brief.md",
  ];
  const paths: string[] = [];
  for (const [index, name] of names.entries()) {
    const file = join(sources, name);
    await writeFile(
      file,
      `# ${name}\n\nDocument ${index + 1} records ${100 + index} ship calls.\n`,
    );
    paths.push(file);
  }
  const seeded = await window.evaluate(async (filePaths) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({
      name: "Kestrel Bay Operations",
      description: "",
    });
    const added = await bridge.addDocuments(filePaths, { groupId: folder.id });
    await bridge.setOwnAiProgram("claude-code", true);
    return {
      folderId: folder.id,
      docIds: added.added,
    };
  }, paths);
  await expectReadyDocuments(window, names.length);
  return seeded;
}

async function waitForMenusGone(window: Page): Promise<void> {
  await expect
    .poll(() =>
      window.evaluate(() => document.querySelectorAll('[role="menu"]:popover-open').length),
    )
    .toBe(0);
  if (STILLS_DIR) await window.waitForTimeout(300);
}

async function triggerAskAboutFolder(window: Page, folderName: string): Promise<void> {
  await openAll(window);
  await showAllAs(window, "list");
  await openFolderInAll(window, folderName);
  await fromFolderMenu(window, "folder.ask");
  await expectHomeInFront(window);
  await waitForMenusGone(window);
}

async function triggerAskAboutDocuments(
  window: Page,
  folderName: string,
  docIds: readonly string[],
): Promise<void> {
  await openAll(window);
  await showAllAs(window, "list");
  await openFolderInAll(window, folderName);
  await window.keyboard.press("Escape");
  for (const id of docIds) {
    const item = allItemByKey(window, `document:${id}`).getByTestId("all-open");
    await expect(item).toBeVisible();
    await pointAndClick(window, item, { modifiers: ["ControlOrMeta"] });
  }
  const first = allItemByKey(window, `document:${docIds[0]}`).getByTestId("all-open");
  await pointAndClick(window, first, { button: "right" });
  await window
    .getByTestId("document-file-actions")
    .filter({ visible: true })
    .getByTestId("document.ask")
    .click();
  await expectHomeInFront(window);
  await waitForMenusGone(window);
}

async function expectNoOverflow(window: Page, containerTestId: string): Promise<void> {
  const overflow = await window.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!el) return -1;
    const box = el.getBoundingClientRect();
    let maxRight = box.right;
    for (const child of el.querySelectorAll("*")) {
      const r = child.getBoundingClientRect();
      if (r.width > 0 && r.right > maxRight) maxRight = r.right;
    }
    return Math.round((maxRight - box.right) * 10) / 10;
  }, containerTestId);
  expect(overflow).toBeGreaterThanOrEqual(0);
  expect(overflow).toBeLessThanOrEqual(1);
}

test("Home ask box and Note foot render 1, 3, and 3+count removable scope chips across languages, themes, and widths", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1200, 800);
    const { folderId, docIds } = await seedLibraryAndTickedAi(window);

    const scopes: {
      key: "1chip" | "3chips" | "3plus";
      scope: SearchScope;
      trigger: () => Promise<void>;
      visibleChips: number;
      moreCount: number;
    }[] = [
      {
        key: "1chip",
        scope: { folderIds: [folderId], tagIds: [], documentIds: [] },
        trigger: () => triggerAskAboutFolder(window, "Kestrel Bay Operations"),
        visibleChips: 1,
        moreCount: 0,
      },
      {
        key: "3chips",
        scope: { folderIds: [], tagIds: [], documentIds: docIds.slice(0, 3) },
        trigger: () =>
          triggerAskAboutDocuments(window, "Kestrel Bay Operations", docIds.slice(0, 3)),
        visibleChips: 3,
        moreCount: 0,
      },
      {
        key: "3plus",
        scope: { folderIds: [], tagIds: [], documentIds: docIds },
        trigger: () => triggerAskAboutDocuments(window, "Kestrel Bay Operations", docIds),
        visibleChips: 3,
        moreCount: 2,
      },
    ];

    const noteIds: Record<string, string> = {};
    for (const item of scopes) {
      noteIds[item.key] = await window.evaluate(
        async ({ title, scope }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const mind = await bridge.createMind({ title, headed: true, scope });
          return mind.id;
        },
        { title: `Scoped Note (${item.key})`, scope: item.scope },
      );
    }

    if (STILLS_DIR) {
      await mkdir(STILLS_DIR, { recursive: true });
      const langs = ["en", "zh-CN"] as const;
      const themes = ["light", "dark"] as const;
      const widths = [900, 1600] as const;

      for (const item of scopes) {
        await setLanguage(window, "en");
        await setTheme(window, "light");
        await setWindowSize(app, window, 1200, 800);
        await item.trigger();
        await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(item.visibleChips);
        if (item.moreCount > 0) {
          await expect(window.getByTestId("home-ask-scope-more")).toBeVisible();
        }
        for (const lang of langs) {
          await setLanguage(window, lang);
          for (const theme of themes) {
            await setTheme(window, theme);
            for (const width of widths) {
              await setWindowSize(app, window, width, 800);
              await expectNoOverflow(window, "home-ask-box");
              if (item.key === "3plus" && width === 1600) {
                const tops = await window.evaluate(() =>
                  [
                    ...document.querySelectorAll(
                      '[data-testid="home-ask-scope-chip"], [data-testid="home-ask-scope-more"]',
                    ),
                  ].map((el) => Math.round(el.getBoundingClientRect().top)),
                );
                expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2);
              }
              await window.screenshot({
                path: join(STILLS_DIR, `home-${item.key}-${lang}-${theme}-${width}.png`),
                animations: "disabled",
              });
            }
          }
        }
      }

      for (const item of scopes) {
        await setLanguage(window, "en");
        await setTheme(window, "light");
        await setWindowSize(app, window, 1200, 800);
        await openFromAllByKey(window, `mind:${noteIds[item.key]}`);
        await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteIds[item.key] ?? "");
        const foot = window.locator(
          '[data-testid="tab-group"][data-focused] [data-testid="note-ask"]',
        );
        await expect(foot.getByTestId("note-ask-scope-chip")).toHaveCount(1);
        for (const lang of langs) {
          await setLanguage(window, lang);
          for (const theme of themes) {
            await setTheme(window, theme);
            for (const width of widths) {
              await setWindowSize(app, window, width, 800);
              await expectNoOverflow(window, "note-ask-box");
              const sameLine = await window.evaluate(() => {
                const note = document
                  .querySelector(
                    '[data-testid="tab-group"][data-focused] [data-testid="note-ask-note-chip"]',
                  )
                  ?.getBoundingClientRect();
                const scope = document
                  .querySelector(
                    '[data-testid="tab-group"][data-focused] [data-testid="note-ask-scope-chip"]',
                  )
                  ?.getBoundingClientRect();
                if (!note || !scope) return false;
                return Math.abs(note.top - scope.top) <= 2;
              });
              expect(sameLine).toBe(true);
              await window.screenshot({
                path: join(STILLS_DIR, `note-${item.key}-${lang}-${theme}-${width}.png`),
                animations: "disabled",
              });
            }
          }
        }
      }
    } else {
      const threePlus = scopes[2];
      if (!threePlus) throw new Error("missing 3plus scope");
      await threePlus.trigger();
      await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(3);
      await expect(window.getByTestId("home-ask-scope-more")).toHaveText("+2 more");
      await window.getByTestId("home-ask-scope-more").click();
      await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(5);
      await window.getByTestId("home-ask-scope-fewer").click();
      await expect(window.getByTestId("home-ask-scope-chip")).toHaveCount(3);
      await window.getByTestId("home-ask-scope-remove").first().click();
      await expect(window.getByTestId("home-ask-scope-more")).toHaveText("+1 more");

      await openFromAllByKey(window, `mind:${noteIds["3plus"]}`);
      const foot = window.locator(
        '[data-testid="tab-group"][data-focused] [data-testid="note-ask"]',
      );
      await expect(foot.getByTestId("note-ask-scope-chip")).toHaveCount(1);
      await expect(foot.getByTestId("note-ask-scope-chip")).toContainText("5 Documents");
      await foot.getByTestId("note-ask-scope-remove").click();
      await expect(foot.getByTestId("note-ask-scope-remove")).toHaveCount(0);
      await expect(foot.getByTestId("note-ask-scope-chip")).toHaveAttribute(
        "data-scope-kind",
        "all",
      );
    }
  } finally {
    await app.close();
  }
});
