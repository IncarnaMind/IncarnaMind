import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { COLUMN_DEFAULT, COLUMN_MIN } from "../src/renderer/src/components/tabs/windowColumn";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  dragBy,
  expectInputRows,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  paintOf,
  pointAndClick,
  removeDataFolder,
  setGroupBeside,
  setLanguage,
  setWindowSize,
  widthOf,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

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

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);

async function setAppearance(window: Page, appearance: "light" | "dark") {
  await window.evaluate(
    (theme) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { appearance: theme },
      }),
    appearance,
  );
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function shot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`), animations: "disabled" });
}

async function setupWorkspace(window: Page) {
  const report = join(sources, "Annual report 2025.md");
  await writeFile(
    report,
    "# Annual report 2025\n\nIn 2025 the harbour handled 1,240 ship calls across Kestrel Bay.\n",
  );
  const made = await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments([path], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return { folderId: folder.id };
  }, report);
  await expectReadyDocuments(window, 1);
  const firstId = await writeNote(
    window,
    "Harbour crossings review 2025",
    [
      { text: "The harbour handled 1,240 ship calls in 2025." },
      { text: "Freight vans load before foot passengers on the 07:40 crossing." },
    ],
    { folderId: made.folderId },
  );
  const secondId = await writeNote(
    window,
    "Second berth schedule",
    [{ text: "A second ramp is planned for 2027 at Kestrel Bay." }],
    { folderId: made.folderId },
  );
  return { ...made, firstId, secondId };
}

async function openNote(window: Page, mindId: string) {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

// protects=the line between a Note's conversation column and the Note drags, moves with arrow keys, resets on double-click, remembers its width across Notes and restarts, clamps when the window narrows or a second group opens before collapsing to the foot, and keeps input rows, steps, ask card commands, reply tables and history popover uncut at least and most widths (#4044); fails_when=the column stays fixed at 360px, ignores keyboard/double-click/restart, squeezes the Note below NOTE_PANE, forgets the remembered width after narrowing, or cuts off content at min/max width
test("Note conversation column resizes by drag, keys and double-click, persists across restart, clamps on narrow windows and two tab groups, and fits all content at min and max width (#4044)", async () => {
  test.setTimeout(180_000);
  const launch = () =>
    launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });

  let { app, window } = await launch();
  await acceptPlainTextKeys(window);
  let firstId = "";
  let secondId = "";
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const ids = await setupWorkspace(window);
    firstId = ids.firstId;
    secondId = ids.secondId;
    await openNote(window, firstId);

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await nextRun("reply-table");
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Compare the late crossings in a table");
    await window.keyboard.press("Enter");
    await expect(group.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 20_000,
    });
    await pointAndClick(window, group.getByTestId("note-ask-pill-open"));
    await fromConversationMenu(
      window,
      group.getByTestId("note-ask-panel"),
      "conversation-move-left",
    );

    const column = window.getByTestId("note-column");
    const rod = window.getByTestId("note-column-resize");
    await expect(column).toBeVisible();
    await expect(rod).toBeVisible();
    expect(Math.round(await widthOf(column))).toBe(COLUMN_DEFAULT);

    const cursor = await rod.evaluate((el) => getComputedStyle(el).cursor);
    expect(cursor).toBe("col-resize");

    const beforeNote = await widthOf(group);
    await dragBy(window, rod, 120);
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(COLUMN_DEFAULT + 120);
    const afterNote = await widthOf(group);
    expect(Math.round(beforeNote - afterNote)).toBeGreaterThanOrEqual(118);
    expect(Math.round(beforeNote - afterNote)).toBeLessThanOrEqual(122);

    await rod.focus();
    await expect(rod).toBeFocused();
    await window.keyboard.press("ArrowLeft");
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(COLUMN_DEFAULT + 110);
    await window.keyboard.press("Shift+ArrowLeft");
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(COLUMN_DEFAULT + 60);
    await window.keyboard.press("ArrowRight");
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(COLUMN_DEFAULT + 70);

    await rod.dblclick();
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(COLUMN_DEFAULT);

    await dragBy(window, rod, 600);
    const maxAttr = Number(await rod.getAttribute("aria-valuemax"));
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(maxAttr);
    expect(Math.round(await widthOf(group))).toBeGreaterThanOrEqual(570);

    await dragBy(window, rod, -600);
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(COLUMN_MIN);

    await dragBy(window, rod, 520 - COLUMN_MIN);
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(520);

    await openNote(window, secondId);
    await expect(column).toBeVisible();
    expect(Math.round(await widthOf(column))).toBe(520);
    await openNote(window, firstId);
    expect(Math.round(await widthOf(column))).toBe(520);

    await setWindowSize(app, window, 1220, 900);
    await expect(column).toBeVisible();
    await expect.poll(async () => Math.round(await widthOf(column))).toBeLessThan(520);
    expect(Math.round(await widthOf(column))).toBeGreaterThanOrEqual(COLUMN_MIN);
    expect(Math.round(await widthOf(group))).toBeGreaterThanOrEqual(570);

    await setWindowSize(app, window, 1100, 900);
    await expect(column).toHaveCount(0);

    await setWindowSize(app, window, 1440, 900);
    await expect(column).toBeVisible();
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(520);

    await setWindowSize(app, window, 1600, 900);
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(520);
    await setGroupBeside(window, true);
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    await expect(column).toBeVisible();
    const twoGroupMax = Number(await rod.getAttribute("aria-valuemax"));
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(twoGroupMax);
    const groupWidths = await window
      .getByTestId("tab-group")
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
    expect(Math.max(...groupWidths)).toBeGreaterThanOrEqual(570);
    expect(Math.min(...groupWidths)).toBeGreaterThanOrEqual(400);
    await setGroupBeside(window, false);
    await expect(window.getByTestId("tab-group")).toHaveCount(1);
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(520);
  } finally {
    await app.close();
  }

  ({ app, window } = await launch());
  await acceptPlainTextKeys(window);
  try {
    await setWindowSize(app, window, 1440, 900);
    await openNote(window, firstId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const column = window.getByTestId("note-column");
    const rod = window.getByTestId("note-column-resize");
    if ((await column.count()) === 0) {
      await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
      await expect(column.or(group.getByTestId("note-ask-panel"))).toBeVisible();
      if ((await group.getByTestId("note-ask-panel").count()) > 0) {
        await fromConversationMenu(
          window,
          group.getByTestId("note-ask-panel"),
          "conversation-move-left",
        );
      }
    }
    await expect(column).toBeVisible();
    await expect.poll(async () => Math.round(await widthOf(column))).toBe(520);

    const repliesBefore = await column.getByTestId("note-column-reply").count();
    await nextRun("reply-table");
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Compare the late crossings in a table");
    await window.keyboard.press("Enter");
    await expect(column.getByTestId("note-column-reply")).toHaveCount(repliesBefore + 1, {
      timeout: 20_000,
    });
    await expect(column.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 20_000 });
    const stepsToggle = column.getByTestId("note-column-steps-toggle").last();
    await expect(stepsToggle).toBeVisible({ timeout: 20_000 });
    await expect(column.getByTestId("note-ask-model")).toBeVisible();
    await expect(column.getByTestId("note-ask-mode-choice")).toBeVisible();
    await pointAndClick(window, stepsToggle);
    await expect(column.locator(".note-column-list").last()).toBeVisible();

    await nextRun("ask-command");
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Run the harbour summary script");
    await window.keyboard.press("Enter");
    const ASK_COMMAND = "python3 late_crossings.py --crossing 07:40 delays-2026.csv > late.md";
    const askCard = column.getByTestId("own-ask-card");
    await expect(askCard).toBeVisible({ timeout: 20_000 });
    await expect(askCard).toContainText(ASK_COMMAND);

    const maxWidth = Number(await rod.getAttribute("aria-valuemax"));
    const widthsToCheck = [
      { label: "min", target: COLUMN_MIN },
      { label: "default", target: COLUMN_DEFAULT },
      { label: "max", target: maxWidth },
    ] as const;

    const assertNothingClipped = async (tag: string) => {
      await expectInputRows(column.getByTestId("note-ask-box"));
      const metrics = await column.evaluate((el) => {
        const colRect = el.getBoundingClientRect();
        const body = el.querySelector<HTMLElement>(".note-column-body");
        const tableWrap = el.querySelector<HTMLElement>(".tableWrapper");
        const askValue = el.querySelector<HTMLElement>(".own-ask-value");
        const steps = el.querySelector<HTMLElement>(".note-column-list");
        return {
          bodyOverflowX: body ? body.scrollWidth - body.clientWidth : 0,
          tableWrapRightClip: tableWrap
            ? tableWrap.getBoundingClientRect().right - colRect.right
            : 0,
          askCommandText: askValue?.textContent?.trim() ?? "",
          askCommandRightClip: askValue
            ? askValue.getBoundingClientRect().right - colRect.right
            : 0,
          stepsRightClip: steps ? steps.getBoundingClientRect().right - colRect.right : 0,
        };
      });
      expect(metrics.bodyOverflowX, `${tag}: body has no horizontal overflow`).toBeLessThanOrEqual(
        2,
      );
      expect(metrics.tableWrapRightClip, `${tag}: table wrapper inside column`).toBeLessThanOrEqual(
        1,
      );
      expect(metrics.askCommandText, `${tag}: ask command whole`).toContain(ASK_COMMAND);
      expect(metrics.askCommandRightClip, `${tag}: ask command inside column`).toBeLessThanOrEqual(
        1,
      );
      expect(metrics.stepsRightClip, `${tag}: steps inside column`).toBeLessThanOrEqual(1);

      await pointAndClick(window, column.getByTestId("conversation-history-button"));
      const popover = window.getByTestId("note-history-popover");
      await expect(popover).toBeVisible();
      const popBox = await popover.boundingBox();
      const vp = window.viewportSize();
      expect(popBox, `${tag}: history popover box`).not.toBeNull();
      if (popBox && vp) {
        expect(popBox.x, `${tag}: popover left inside window`).toBeGreaterThanOrEqual(0);
        expect(popBox.x + popBox.width, `${tag}: popover right inside window`).toBeLessThanOrEqual(
          vp.width + 1,
        );
      }
      await pointAndClick(window, popover.getByTestId("note-history-close"));
      await expect(popover).toHaveCount(0);
      await window.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    };

    const frameReplyAndAsk = async () => {
      await column.evaluate((el) => {
        const body = el.querySelector<HTMLElement>(".note-column-body");
        const replies = el.querySelectorAll<HTMLElement>(".note-column-reply");
        const reply = replies[replies.length - 1];
        if (!body || !reply) return;
        const bodyRect = body.getBoundingClientRect();
        const replyRect = reply.getBoundingClientRect();
        body.scrollTop = Math.max(0, body.scrollTop + replyRect.top - bodyRect.top - 12);
      });
      await window.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    };

    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      for (const theme of ["light", "dark"] as const) {
        await setAppearance(window, theme);
        const header = column.locator(".note-column-head");
        const strip = group.getByTestId("tab-strip");
        await expect(header).toHaveCSS("background-color", (await paintOf(strip)).background);
        await expect(header).toHaveCSS("height", "36px");
        await expect(strip).toHaveCSS("height", "36px");
        await expect(header).toHaveCSS("border-bottom-width", "0px");
        await expect(strip).toHaveCSS("border-bottom-width", "0px");
        await expect(header).toHaveCSS("padding-right", "16px");
        for (const { label, target } of widthsToCheck) {
          const current = Math.round(await widthOf(column));
          if (current !== target) {
            await dragBy(window, rod, target - current);
            await expect.poll(async () => Math.round(await widthOf(column))).toBe(target);
          }
          await frameReplyAndAsk();
          await shot(window, `note-column-${label}-${lang}-${theme}`);
          if (theme === "light") {
            await assertNothingClipped(`${lang}-${theme}-${label}`);
          }
        }
        if (theme === "light") {
          for (let step = COLUMN_MIN + 8; step < COLUMN_DEFAULT; step += 8) {
            const current = Math.round(await widthOf(column));
            await dragBy(window, rod, step - current);
            await expect.poll(async () => Math.round(await widthOf(column))).toBe(step);
            await expectInputRows(column.getByTestId("note-ask-box"));
          }
        }
      }
    }

    await pointAndClick(window, column.getByTestId("note-ask-stop"));
  } finally {
    await app.close();
  }
});
