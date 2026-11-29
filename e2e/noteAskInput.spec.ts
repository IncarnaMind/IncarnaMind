/**
 * The Note's input (#3919):
 * 1. Each Note keeps its own unsent text across Note switches and split panes.
 * 2. An open check card stays clear of the Note's input so a click on the input focuses it.
 * 3. A request past the 4,000-character limit warns inline where the User types before sending,
 *    disables Send, and never raises a toast over Send or the pickers.
 * 4. A message sent while a request runs leaves the running request in view.
 * 5. The Check button keeps its word even in a crowded tab strip.
 */
import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { MAX_NOTE_ASK_CHARS } from "../src/shared/noteAsk";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  checkNote,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  sidebarFolder,
  writeNote,
} from "./app";

test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

const LANGUAGES = ["en", "zh-CN"] as const;
type Language = (typeof LANGUAGES)[number];

const EXPECTED = {
  en: {
    tooLong: (count: number) =>
      `${new Intl.NumberFormat("en").format(count)} of 4,000 characters — shorten to send.`,
    checkWord: "Check",
  },
  "zh-CN": {
    tooLong: (count: number) =>
      `已输入 ${new Intl.NumberFormat("zh-CN").format(count)} 个字符，最多 4,000 个，缩短后再发送。`,
    checkWord: "核对",
  },
} as const;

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

async function captureIfRequested(
  app: Parameters<typeof setWindowSize>[0],
  window: Page,
  name: string,
  lang: Language,
  sizes: { width: number; height: number }[] = [
    { width: 1440, height: 900 },
    { width: 900, height: 760 },
  ],
) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  for (const { width, height } of sizes) {
    await setWindowSize(app, window, width, height);
    for (const theme of ["light", "dark"] as const) {
      await setAppearance(window, theme);
      await motionSettled(window);
      await window.screenshot({
        path: join(folder, `${name}-${width}-${lang}-${theme}.png`),
        animations: "disabled",
      });
    }
  }
  await setAppearance(window, "light");
  await setWindowSize(app, window, 1440, 900);
  await motionSettled(window);
}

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

async function setupOwnAi(window: Page): Promise<{ folderId: string }> {
  const report = join(sources, "Annual report 2025.md");
  await writeFile(
    report,
    "# Annual report 2025\n\nIn 2025 the harbour handled 1,240 ship calls.\n",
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
  return made;
}

async function openNote(window: Page, mindId: string) {
  const folderRow = sidebarFolder(window, "Kestrel Bay").getByTestId("folder-row");
  if ((await folderRow.getAttribute("aria-expanded")) !== "true") {
    await pointAndClick(window, folderRow);
  }
  await pointAndClick(
    window,
    window.locator(`[data-testid="mind-row"][data-mind-id="${mindId}"]`).first(),
  );
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

for (const lang of LANGUAGES) {
  test(`each Note keeps its own unsent draft, warns inline past the length limit before sending, and leaves a running request in view when a follow-up is sent (${lang})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, lang);
      await setWindowSize(app, window, 1440, 900);
      const { folderId } = await setupOwnAi(window);

      const mindA = await writeNote(window, "Note Alpha", [{ text: "Alpha paragraph." }], {
        folderId,
      });
      const mindB = await writeNote(
        window,
        "Notes from the Wayline pilot interviews",
        [{ text: "Beta paragraph." }],
        { folderId },
      );

      await openNote(window, mindA);
      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const input = group.getByTestId("note-ask-input");
      const box = group.getByTestId("note-ask-box");
      const send = group.getByTestId("note-ask-send");

      // 1. Per-Note unsent draft across Note switches.
      await pointAndClick(window, input);
      await window.keyboard.type("Draft only for Note Alpha");
      await expect(input).toHaveValue("Draft only for Note Alpha");

      await openNote(window, mindB);
      await expect(input).toHaveValue("");
      await captureIfRequested(app, window, "p1-per-note-draft", lang);

      await pointAndClick(window, input);
      await window.keyboard.type("Draft only for Note Beta");
      await expect(input).toHaveValue("Draft only for Note Beta");

      await openNote(window, mindA);
      await expect(input).toHaveValue("Draft only for Note Alpha");
      await openNote(window, mindB);
      await expect(input).toHaveValue("Draft only for Note Beta");

      // 2. Inline length limit before sending (exact boundary + over limit at 900 and 1440 px).
      await input.fill("a".repeat(MAX_NOTE_ASK_CHARS));
      await expect(box).not.toHaveAttribute("data-too-long");
      await expect(group.getByTestId("note-ask-too-long")).toHaveCount(0);
      await expect(send).toBeEnabled();

      const overText = "Please read every interview and compare each depot. ".repeat(92).trim();
      const overLength = overText.length;
      expect(overLength).toBeGreaterThan(MAX_NOTE_ASK_CHARS);
      await input.fill(overText);

      const limitLine = group.getByTestId("note-ask-too-long");
      await expect(limitLine).toBeVisible();
      await expect(limitLine).toHaveText(EXPECTED[lang].tooLong(overLength));
      await expect(box).toHaveAttribute("data-too-long", "");
      await expect(input).toHaveAttribute("aria-invalid", "true");
      await expect(send).toBeDisabled();

      // Pressing Enter while over the limit never sends and never shows an error toast.
      await pointAndClick(window, input);
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("error-notice")).toHaveCount(0);
      await expect(input).toHaveValue(overText);

      // Verify at 1440 and 900 px that Send and the pickers stay uncovered and inside the box.
      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, width === 900 ? 760 : 900);
        await motionSettled(window);
        const layout = await group.evaluate((el) => {
          const boxRect = el.querySelector('[data-testid="note-ask-box"]')?.getBoundingClientRect();
          const limitRect = el
            .querySelector('[data-testid="note-ask-too-long"]')
            ?.getBoundingClientRect();
          const sendRect = el
            .querySelector('[data-testid="note-ask-send"]')
            ?.getBoundingClientRect();
          const overlap = (a?: DOMRect, b?: DOMRect) =>
            Boolean(
              a &&
                b &&
                a.left < b.right &&
                a.right > b.left &&
                a.top < b.bottom &&
                a.bottom > b.top,
            );
          return {
            limitInsideBox: Boolean(
              boxRect &&
                limitRect &&
                limitRect.left >= boxRect.left - 1 &&
                limitRect.right <= boxRect.right + 1,
            ),
            limitCoversSend: overlap(limitRect, sendRect),
          };
        });
        expect(layout.limitInsideBox, `width ${width}`).toBe(true);
        expect(layout.limitCoversSend, `width ${width}`).toBe(false);
      }
      await captureIfRequested(app, window, "p3-inline-limit", lang);

      // Shortening below the limit clears the warning and re-enables Send.
      await input.fill("Shortened request");
      await expect(limitLine).toHaveCount(0);
      await expect(box).not.toHaveAttribute("data-too-long");
      await expect(send).toBeEnabled();
      await input.fill("");

      // 3. A message sent while a request runs leaves the running request in view.
      await writeFile(join(bin, "mode"), "explain");
      await pointAndClick(window, input);
      await window.keyboard.type("First turn to fill history");
      await window.keyboard.press("Enter");
      await expect(group.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 15_000,
      });
      await pointAndClick(window, input);
      await window.keyboard.type("Second turn so the panel overflows");
      await window.keyboard.press("Enter");
      await expect(group.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 15_000,
      });

      await writeFile(join(bin, "mode.step"), "0");
      await writeFile(join(bin, "mode"), "queue-step");
      await pointAndClick(window, input);
      await window.keyboard.type("Running request that stays visible");
      await window.keyboard.press("Enter");
      await expect(group.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "working", {
        timeout: 15_000,
      });

      await pointAndClick(window, input);
      await window.keyboard.type("Keep every interviewee name in it");
      await window.keyboard.press("Enter");
      const panel = group.getByTestId("note-ask-panel");
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId("note-column-held")).toBeVisible();
      await motionSettled(window);

      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, width === 900 ? 760 : 900);
        await motionSettled(window);
        const visible = await panel.evaluate((el) => {
          const body = el.querySelector('[data-testid="note-conversation-body"]');
          const turns = [...(body?.querySelectorAll('[data-testid="note-column-turn"]') ?? [])];
          const running = turns.at(-2);
          const runningBubble = running?.querySelector(".note-column-bubble") ?? running;
          const held = turns.at(-1);
          const bRect = body?.getBoundingClientRect();
          const rRect = runningBubble?.getBoundingClientRect();
          const hRect = held?.getBoundingClientRect();
          return {
            runningVisible: Boolean(
              bRect && rRect && rRect.bottom > bRect.top + 8 && rRect.top < bRect.bottom - 8,
            ),
            heldVisible: Boolean(
              bRect && hRect && hRect.bottom > bRect.top + 8 && hRect.top < bRect.bottom - 8,
            ),
            heldHasNewest: held?.hasAttribute("data-newest") ?? false,
          };
        });
        expect(visible.runningVisible, `running turn visible at ${width}px`).toBe(true);
        expect(visible.heldVisible, `held turn visible at ${width}px`).toBe(true);
        expect(visible.heldHasNewest, `held turn does not claim newest room at ${width}px`).toBe(
          false,
        );
      }
      await captureIfRequested(app, window, "p4-midrun-in-view", lang);
      await writeFile(join(bin, "mode.step"), "3");
    } finally {
      await app.close();
    }
  });

  test(`a check card near the bottom stays clear of the Note input and a click on the input focuses it; a crowded tab strip keeps the Check button's word (${lang})`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: join(bin, "claude"),
      fakeChat: true,
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await connectLocalChatModel(window);
      await setLanguage(window, lang);
      await setWindowSize(app, window, 1440, 900);

      const tides = buildPdf([
        { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
      ]);
      await writeFile(join(sources, "Tides.pdf"), tides);
      const folderId = await window.evaluate(
        async (path) => {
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
          return folder.id;
        },
        join(sources, "Tides.pdf"),
      );
      await expectReadyDocuments(window, 1);

      const paragraphs = Array.from({ length: 30 }, (_, i) => ({
        text: `Harbour observation paragraph ${i + 1} with steady tide measurements across the channel and calm seas throughout the morning crossing.`,
      }));
      const mindId = await writeNote(
        window,
        "Summary of the Wayline pilot interviews",
        paragraphs,
        { folderId },
      );
      await openNote(window, mindId);

      // Run check so unsupported marks land, then switch to own-AI-only so NoteAsk floats at foot.
      await checkNote(window);
      const marks = window.locator('[data-testid="claim-mark"][data-check="unsupported"]');
      await expect(marks.nth(14)).toBeVisible({ timeout: 30_000 });
      const mark = marks.nth(14);
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        for (const provider of await bridge.listChatProviders()) {
          await bridge.deleteChatProvider(provider.id);
        }
      });
      await expect(window.getByTestId("note-ask-box")).toBeVisible();
      await motionSettled(window);

      // Scroll the mark ~120px above the Note input box and open its check card.
      const scroller = window.getByTestId("mind-scroller");
      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, width === 900 ? 760 : 900);
        await motionSettled(window);
        const markY = (await mark.boundingBox())?.y ?? 0;
        const askTop = (await window.getByTestId("note-ask-box").boundingBox())?.y ?? 700;
        await scroller.evaluate(
          (el, delta) => {
            el.scrollTop += delta;
          },
          markY - (askTop - 120),
        );
        await motionSettled(window);

        await pointAndClick(window, mark);
        const card = window.locator('[data-testid="claim-card"]');
        await expect(card).toBeVisible();
        await motionSettled(window);

        const check = await window.evaluate(() => {
          const c = document.querySelector('[data-testid="claim-card"]')?.getBoundingClientRect();
          const b = document.querySelector('[data-testid="note-ask-box"]')?.getBoundingClientRect();
          const inp = document
            .querySelector('[data-testid="note-ask-input"]')
            ?.getBoundingClientRect();
          const overlap = Boolean(
            c && b && c.left < b.right && c.right > b.left && c.top < b.bottom && c.bottom > b.top,
          );
          let hit: string | null = null;
          if (inp) {
            const at = document.elementFromPoint(
              inp.left + inp.width / 2,
              inp.top + inp.height / 2,
            );
            hit = at?.closest("[data-testid]")?.getAttribute("data-testid") ?? null;
          }
          return { overlap, hit };
        });
        expect(check.overlap, `check card clear of Note input at ${width}px`).toBe(false);
        expect(check.hit, `Note input directly hittable at ${width}px`).toBe("note-ask-input");

        if (width === 1440 && process.env.INCARNAMIND_SCREENSHOTS) {
          await captureIfRequested(app, window, "p2-card-clear-of-input", lang, [
            { width: 1440, height: 900 },
          ]);
        } else if (width === 900 && process.env.INCARNAMIND_SCREENSHOTS) {
          await captureIfRequested(app, window, "p2-card-clear-of-input", lang, [
            { width: 900, height: 760 },
          ]);
          await setWindowSize(app, window, 900, 760);
          await motionSettled(window);
        }

        // Clicking the Note input focuses it and accepts typed text instead of landing on the card.
        const input = window.getByTestId("note-ask-input");
        await pointAndClick(window, input);
        await expect(card).toHaveCount(0);
        await expect(input).toBeFocused();
        await window.keyboard.type(`Ask at ${width}`);
        await expect(input).toHaveValue(`Ask at ${width}`);
        await input.fill("");
      }

      // Crowded tab strip: Check button keeps its word alongside its count ("Check 105" / "核对 105").
      const manySentences = Array.from(
        { length: 105 },
        (_, i) => `Sentence number ${i + 1} states a harbour figure for testing.`,
      );
      const bigMindId = await writeNote(
        window,
        "Summary of the Wayline pilot interviews",
        manySentences.map((text) => ({ text })),
        { folderId },
      );
      await openNote(window, bigMindId);
      await setWindowSize(app, window, 1280, 800);
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      await expect(window.getByTestId("tab-group")).toHaveCount(2);
      await motionSettled(window);

      for (const { width, height } of [
        { width: 1280, height: 800 },
        { width: 900, height: 760 },
      ]) {
        await setWindowSize(app, window, width, height);
        await motionSettled(window);
        const stripState = await window.evaluate(() => {
          const strips = [
            ...document.querySelectorAll(
              '[data-testid="tab-strip"]:has([data-testid="note-check"])',
            ),
          ];
          return strips.map((strip) => {
            const btn = strip.querySelector('[data-testid="note-check"]');
            const words = btn?.querySelector(".note-check-words");
            const count = btn?.querySelector(".note-check-count");
            const wBox = words?.getBoundingClientRect();
            return {
              compact: strip.hasAttribute("data-check-compact"),
              wordsText: words?.textContent ?? "",
              wordsWidth: wBox ? Math.round(wBox.width) : 0,
              countText: count?.textContent ?? "",
            };
          });
        });
        expect(stripState.length).toBeGreaterThan(0);
        for (const each of stripState) {
          expect(each.compact, `no compact word hiding at ${width}px`).toBe(false);
          expect(each.wordsText, `Check word kept at ${width}px`).toBe(EXPECTED[lang].checkWord);
          expect(each.wordsWidth, `Check word visibly drawn at ${width}px`).toBeGreaterThan(10);
          expect(each.countText).toBe("105");
        }
      }
      await captureIfRequested(app, window, "p5a-check-keeps-word", lang, [
        { width: 1280, height: 800 },
        { width: 900, height: 760 },
        { width: 1440, height: 900 },
      ]);
    } finally {
      await app.close();
    }
  });
}
