import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { GROUP_MIN_WIDTH } from "../src/renderer/src/groupWidths";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setSidebarShown,
  setWindowSize,
  watchShifts,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * The Note's Check in its tab strip (#3794, #3765, #2519): from the press on, a check run to its
 * end with no input moves nothing in the strip, nor its card: the Check and its Stop keep the
 * widest room they had until the User types. At a group's least width the Check is whole and the
 * shown tab keeps its title. A strip short of room gives way in one order whatever its width:
 * Version leaves, then Export, then the Check gives up its word, before the tab goes under its
 * least width; only past the tab's icon and ✕ do the Note's other controls give up their room, and
 * then the Check its start, never its end; the ⋯ and its Stop stay. A row that is full only while a check runs gives up what the run would take before the
 * press, so the press moves nothing to the right of the Check, nor the card that follows it (#3765).
 * The tabs beside a resting Check take the room a run would, and give it only to a run (#3957).
 */

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const SENTENCES = [
  "Spring tides happen at new and full moon.",
  "The Moon raises two bulges of water on the Earth.",
  "Harbours publish the times of high water every 12 months.",
  "Penguins nest on the harbour cliffs.",
];

const WORDS = {
  en: {
    stop: "Stop",
    running: /^Checking… \d+ of 4$/,
    runningTitle: "Checking this note in Claude Code.",
    name: "Tides",
  },
  "zh-CN": {
    stop: "停止",
    running: /^正在核对 \d+\/4…$/,
    runningTitle: "Claude Code 正在核对这篇笔记。",
    name: "潮汐",
  },
} as const;

/** The least width DESIGN.md gives the shown tab, so its title stays readable. */
const SHOWN_LEAST_PX = 132;

let dataDir: string;
let sources: string;
let bin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(bin);
  await removeDataFolder(scenarioDir);
});

async function launchOwnAi() {
  const claude = await installOwnAiDriverShim(bin);
  return launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
}

async function holdNextCheck() {
  const holdFile = join(scenarioDir, "hold");
  const readyFile = join(scenarioDir, "ready");
  await rm(readyFile, { force: true });
  await writeFile(holdFile, "1");
  await writeOwnAiCheckConfig(scenarioDir, { holdFile, readyFile });
  return {
    waitHeld: () => expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true),
    release: async () => {
      await rm(holdFile, { force: true });
      await writeOwnAiCheckConfig(scenarioDir, null);
    },
  };
}

/** The Note with its four sentences and the Document they are checked against. */
async function noteToCheck(window: Page, language: "en" | "zh-CN") {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await setLanguage(window, language);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  await nameMind(window, WORDS[language].name);
  const editor = window.getByTestId("mind-editor");
  await pointAndClick(window, editor);
  await window.keyboard.type(SENTENCES.join(" "));
  await expect(editor).toContainText(SENTENCES.at(-1) ?? "");
  await expect(noteCheck(window)).toHaveAttribute("data-state", "check");
}

/** The test ids in the strip now: what is drawn there, for what may not move. */
const idsIn = (strip: Locator) =>
  strip.evaluate((band) => [
    "tab-strip",
    ...[...band.querySelectorAll("[data-testid]")].map(
      (element) => element.getAttribute("data-testid") ?? "",
    ),
  ]);

/** Where the strip's parts and the card are drawn. */
const placesOf = (strip: Locator) =>
  strip.evaluate((band) => {
    const box = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(",") : "none";
    };
    return {
      tab: box(band.querySelector('[role="tab"][aria-selected="true"]')),
      plus: box(band.querySelector('[data-testid="new-tab"]')),
      room: box(band.querySelector('[data-testid="note-check-place"]')),
      controls: box(band.querySelector('[data-testid="note-controls"]')),
      export: box(band.querySelector('[data-testid="export-mind"]')),
      more: box(band.querySelector('[data-testid="page-menu"]')),
      card: box(document.querySelector('[data-testid="check-card"]')),
    };
  });

/** What each strip shows and where, as a person would see it. */
const stripsNow = (window: Page) =>
  window.evaluate(() => {
    const box = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect ? { left: rect.left, right: rect.right, width: rect.width } : null;
    };
    const drawn = (element: Element | null) =>
      element !== null && element.getClientRects().length > 0;
    const hit = (element: Element | null | undefined) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      const at = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return at !== null && element.contains(at);
    };
    return [...document.querySelectorAll('[data-testid="tab-strip"]')].map((strip) => {
      const tab = strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      const title = tab?.querySelector<HTMLElement>('[data-testid="tab-title"]');
      const controls = strip.querySelector<HTMLElement>('[data-testid="note-controls"]');
      const check = controls?.querySelector('[data-testid="note-check"]');
      const stop = controls?.querySelector('[data-testid="note-check-stop"]');
      const more = strip.querySelector('[data-testid="page-menu"]');
      const others = controls
        ? [...controls.children].filter((each) => !each.matches(".note-head-badge"))
        : [];
      const checkBox = box(check);
      const controlsBox = box(controls);
      return {
        strip: box(strip),
        tab: box(tab),
        chrome: tab && title ? tab.offsetWidth - title.offsetWidth : 0,
        titleWhole: title ? title.clientWidth > 0 && title.scrollWidth <= title.clientWidth : false,
        close: box(tab?.parentElement?.querySelector('[data-testid="tab-close"]')),
        plus: box(strip.querySelector('[data-testid="new-tab"]')),
        plusShown: drawn(strip.querySelector('[data-testid="new-tab"]')),
        exportShown: drawn(strip.querySelector('[data-testid="export-mind"]')),
        versionShown: drawn(strip.querySelector('[data-testid="version-chip"]')),
        compact: strip.hasAttribute("data-check-compact"),
        controls: controlsBox,
        check: checkBox,
        checkHit: check ? hit(check) : null,
        stop: box(stop),
        stopHit: stop ? hit(stop) : null,
        more: box(more),
        moreHit: hit(more),
        checkCut:
          checkBox !== null && controlsBox !== null && checkBox.left < controlsBox.left - 0.5,
        othersCut: others.some((each) => each.scrollWidth > each.clientWidth + 0.5),
      };
    });
  });

/** What stands right of the Check, and the room beside it, as the strip draws them now. */
const besideTheCheck = (strip: Locator) =>
  strip.evaluate((band) => {
    const edges = (selector: string) => {
      const rect = band.querySelector(selector)?.getBoundingClientRect();
      return rect ? [Math.round(rect.left), Math.round(rect.right)] : null;
    };
    return {
      tabHidden: band.querySelector('[data-testid="show-all-tabs"]')?.checkVisibility() === true,
      checkEnd: edges('[data-testid="note-check-place"]')?.[1] ?? null,
      checkWidth: Math.round(
        band.querySelector('[data-testid="note-check-place"]')?.getBoundingClientRect().width ?? 0,
      ),
      version: edges('[data-testid="version-chip"]'),
      export: edges('[data-testid="export-mind"]'),
      more: edges('[data-testid="page-menu"]'),
      tight: band.hasAttribute("data-tight"),
      compact: band.hasAttribute("data-check-compact"),
      spare: Math.round(
        band.querySelector(".tab-strip-spacer")?.getBoundingClientRect().width ?? 0,
      ),
    };
  });

/** The strip of a Note to check, put through runs held at their first sentence. */
function runSteps(window: Page, language: "en" | "zh-CN") {
  const strip = window.getByTestId("tab-strip");
  const editor = window.getByTestId("mind-editor");
  const button = noteCheck(window);
  const stop = strip.getByTestId("note-check-stop");
  let activeHold: Awaited<ReturnType<typeof holdNextCheck>> | null = null;

  /** Wait for ResizeObserver -> rAF strip refit and its React commit before reading the strip. */
  const afterRefit = () =>
    window.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
        ),
    );
  /** The strip once it has fitted: two looks, a moment apart, that agree. */
  const settled = async () => {
    await afterRefit();
    let last = "";
    await expect
      .poll(async () => {
        const now = JSON.stringify(await besideTheCheck(strip));
        const same = now === last;
        last = now;
        return same;
      })
      .toBe(true);
    return besideTheCheck(strip);
  };
  /** The press, and the run held at its first sentence. */
  const started = async () => {
    activeHold = await holdNextCheck();
    await checkNote(window);
    await activeHold.waitHeld();
    await expect(stop).toBeVisible();
  };
  /** Stop: the run's room is held until the User types. */
  const stopped = async () => {
    await pointAndClick(window, stop);
    await expect(stop).toHaveCount(0);
    await activeHold?.release();
    activeHold = null;
    await expect(button).toHaveAttribute("data-state", "check");
  };
  /** A typed sentence, which gives the held room back. */
  const typed = async () => {
    await editor.evaluate((dom) => {
      (dom as unknown as { editor: Editor }).editor.commands.focus("end");
    });
    await focusSettled(window, editor);
    await window.keyboard.type(language === "en" ? " Gulls nest here." : " 海鸥在这里筑巢。");
    await expect(button).toHaveAttribute("data-state", "check");
  };
  const ended = async () => {
    await stopped();
    await typed();
  };
  /** Room taken from the row's end, as the window's own buttons take it on Windows. */
  const take = (px: number) =>
    strip.getByTestId("note-controls").evaluate((element, margin) => {
      element.style.marginLeft = `${margin}px`;
    }, px);
  return { strip, settled, started, stopped, typed, ended, take };
}

for (const language of ["en", "zh-CN"] as const) {
  const words = WORDS[language];

  test(`from the press on, a check runs to its end with no input and nothing else in a full strip moves, its result at the end of the Check's room; Stop by its name stops one, and the Check then opens the card (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window } = await launchOwnAi();
    try {
      // Other Notes in the group first, so its strip has no room to spare.
      await setWindowSize(app, window, 1120, 800);
      for (let other = 0; other < 4; other++) await newMind(window);
      await noteToCheck(window, language);
      const strip = window.getByTestId("tab-strip");
      const button = noteCheck(window);
      const stop = strip.getByTestId("note-check-stop");

      // Stop, by its name, stops a run.
      const firstHold = await holdNextCheck();
      await checkNote(window);
      await firstHold.waitHeld();
      await expect(stop).toBeVisible();
      await expect(stop).toHaveAccessibleName(words.stop);
      await expect(stop).toHaveAttribute("title", words.stop);
      await pointAndClick(window, stop);
      await expect(stop).toHaveCount(0);
      await firstHold.release();
      await expect(
        window.getByTestId("claim-mark").and(window.locator('[data-check="checking"]')),
      ).toHaveCount(0);
      await expect(button).toHaveAttribute("data-state", "check");
      await motionSettled(window);

      // A whole run: the press is the only input.
      const secondHold = await holdNextCheck();
      await checkNote(window);
      await secondHold.waitHeld();
      // Running: how far it has got, drawn, with the run's words in full as its tooltip, and Stop.
      await expect(button.locator(".note-check-words")).toHaveText(words.running);
      await expect(button).toHaveAttribute("title", words.runningTitle);
      await expect(stop).toBeVisible();
      await motionSettled(window);
      const before = await placesOf(strip);
      const kept = new Set([...(await idsIn(strip)), "check-card"]);

      const shifts = await watchShifts(window);
      await secondHold.release();
      await expect(stop).toHaveCount(0, { timeout: 30_000 });
      await expect(button).not.toHaveAttribute("data-state", "checking");
      await motionSettled(window);
      for (const id of await idsIn(strip)) kept.add(id);
      // The strip's parts and the card's own box; the card's rows take what the check found. The
      // run over, the button alone goes to the end of the room it held, beside the next control.
      const moved = (await shifts()).filter(
        (each) => !each.inCard && kept.has(each.testId) && each.testId !== "note-check",
      );
      const trail = moved
        .map(
          (each) =>
            `${each.testId}${each.inCard ? " (in the card)" : ""} ${each.from} to ${each.to}`,
        )
        .join("; ");
      expect(moved, `what moved with no input: ${trail}`).toEqual([]);
      expect(await placesOf(strip)).toEqual(before);
      const [held, at] = [
        await strip.getByTestId("note-check-place").boundingBox(),
        await button.boundingBox(),
      ];
      expect((at?.x ?? 0) + (at?.width ?? 0)).toBeCloseTo((held?.x ?? 0) + (held?.width ?? 0), 0);

      // A press on what the check found opens its card, and never lands on "+".
      await expect(button).toHaveAttribute("data-state", "look");
      await expect(window.getByTestId("check-card")).toHaveCount(0);
      const tabs = await window.getByTestId("mind-tab").count();
      const target = await button.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const at = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return at?.closest("[data-testid]")?.getAttribute("data-testid") ?? "";
      });
      expect(target).toBe("note-check");
      await pointAndClick(window, button);
      await expect(window.getByTestId("check-card")).toBeVisible();
      await expect(window.getByTestId("mind-tab")).toHaveCount(tabs);
    } finally {
      await app.close();
    }
  });

  test(`a press moves nothing right of the Check in a row full only while the check runs, and a row with room keeps Export's word (${language}) (#3765)`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchOwnAi();
    try {
      await setWindowSize(app, window, 1600, 900);
      await noteToCheck(window, language);
      const { strip, settled, started, ended, take } = runSteps(window, language);

      /** The strip at rest, and again in a run held after the press. */
      const pressed = async () => {
        await motionSettled(window);
        const rest = await settled();
        await started();
        const running = await settled();
        await ended();
        return { rest, running };
      };
      const stays = (at: Awaited<ReturnType<typeof pressed>>, about: string) => {
        const note = `${about}: ${JSON.stringify(at)}`;
        expect(at.running.checkEnd, note).toBe(at.rest.checkEnd);
        expect(at.running.version, note).toEqual(at.rest.version);
        expect(at.running.export, note).toEqual(at.rest.export);
        expect(at.running.more, note).toEqual(at.rest.more);
        expect(at.running.tight, note).toBe(at.rest.tight);
      };

      // A row with room: Version and icon-only Export stay put, before the press and in the run.
      const roomy = await pressed();
      stays(roomy, "a row with room");
      expect(roomy.rest.tight, "a row with room isn't tight").toBe(false);
      expect(roomy.running.tight, "and in the run").toBe(false);
      const growth = roomy.running.checkWidth - roomy.rest.checkWidth;
      expect(growth, "the running Check is wider than the resting one").toBeGreaterThan(20);

      // In a run held, the room taken from the row until it turns tight: the edge of the rows the
      // running Check fills.
      await started();
      const tightAt = async (taken: number) => {
        await take(taken);
        return (await settled()).tight;
      };
      let [lo, hi] = [0, roomy.rest.spare];
      while (!(await tightAt(hi))) {
        expect(hi, "the row turns tight as room is taken").toBeLessThan(2000);
        [lo, hi] = [hi, hi + 40];
      }
      // To the pixel: a run one pixel wider than the room kept for it shows only here (#5185).
      while (hi - lo > 1) {
        const middle = Math.round((lo + hi) / 2);
        if (await tightAt(middle)) hi = middle;
        else lo = middle;
      }
      await take(0);
      await expect.poll(async () => (await besideTheCheck(strip)).tight).toBe(false);
      await ended();

      let gaveUpEarly = false;
      for (const past of [0, 8, 20]) {
        const taken = hi + past;
        await take(taken);
        const at = await pressed();
        stays(at, `${taken} px taken, a row full only while it runs`);
        gaveUpEarly ||= at.rest.tight;
      }
      // Those rows had no room for the running Check, and folded into tight before the press.
      expect(gaveUpEarly, "a row without room for the running Check folds into tight at rest").toBe(
        true,
      );
    } finally {
      await app.close();
    }
  });

  test(`beside a resting Check the tabs are whole in room a run would take: a run hides one until the User types (${language}) (#3957, #4163)`, async () => {
    test.setTimeout(240_000);
    const { app, window } = await launchOwnAi();
    try {
      await setWindowSize(app, window, 1600, 900);
      // Another Note in the group, whose tab the strip can hide.
      await newMind(window);
      await nameMind(window, "Harbour log");
      await noteToCheck(window, language);
      const { strip, settled, started, stopped, typed, ended, take } = runSteps(window, language);
      await expect(strip.getByTestId("mind-tab")).toHaveCount(2);
      await motionSettled(window);

      // The most room that can be taken from the row with every tab still whole at rest.
      const hiddenAt = async (taken: number) => {
        await take(taken);
        return (await settled()).tabHidden;
      };
      let [lo, hi] = [0, (await settled()).spare];
      while (!(await hiddenAt(hi))) {
        expect(hi, "a tab hides as room is taken").toBeLessThan(2000);
        [lo, hi] = [hi, hi + 40];
      }
      while (hi - lo > 4) {
        const middle = Math.round((lo + hi) / 2);
        if (await hiddenAt(middle)) hi = middle;
        else lo = middle;
      }
      await take(lo);
      await expect
        .poll(async () => (await besideTheCheck(strip)).tabHidden, {
          message: "every tab is whole beside the resting Check",
        })
        .toBe(false);
      const rest = await settled();
      expect(rest.tabHidden, "every tab stays whole at rest").toBe(false);
      for (const title of await strip.getByTestId("tab-title").all()) {
        await expect(title).toBeInViewport({ ratio: 1 });
      }
      // The tab beside the Note's takes a press at rest, and the Note's tab the next.
      const harbour = strip.getByTestId("mind-tab").filter({ hasText: "Harbour log" });
      const tides = strip.getByTestId("mind-tab").filter({ hasText: words.name });
      await pointAndClick(window, harbour);
      await expect(harbour).toHaveAttribute("aria-selected", "true");
      await pointAndClick(window, tides);
      await expect(tides).toHaveAttribute("aria-selected", "true");
      await expect.poll(settled).toEqual(rest);

      // A run takes that room: a tab hides, and nothing right of the Check moves.
      await started();
      await expect
        .poll(async () => (await besideTheCheck(strip)).tabHidden, {
          message: "the room the tabs had at rest was the run's",
        })
        .toBe(true);
      const running = await settled();
      expect(running.checkEnd).toBe(rest.checkEnd);
      expect(running.version).toEqual(rest.version);
      expect(running.export).toEqual(rest.export);
      expect(running.more).toEqual(rest.more);
      // The Note's tab stays in view, and the hidden one is in the list of all tabs.
      await expect(tides.getByTestId("tab-title")).toBeInViewport({ ratio: 1 });
      await pointAndClick(window, strip.getByTestId("show-all-tabs"));
      await expect(
        strip.getByTestId("show-all-tabs-row").filter({ hasText: "Harbour log" }),
      ).toBeVisible();
      await window.keyboard.press("Escape");

      // The room stays held after the run, then goes back to the tabs with the next typed words.
      await stopped();
      expect((await settled()).tabHidden, "held until the User types").toBe(true);
      await typed();
      await expect(strip.getByTestId("show-all-tabs")).toBeHidden();

      // Through the widths where a run needs the room of a tab and of the list beside it, the
      // Check keeps its word at rest and in the run, and the press moves nothing to its right.
      for (const past of [12, 24, 36, 48]) {
        await take(lo + past);
        await motionSettled(window);
        const before = await settled();
        const about = `${lo + past} px taken: ${JSON.stringify(before)}`;
        expect(before.compact, about).toBe(false);
        await started();
        const pressed = await settled();
        expect(pressed.compact, about).toBe(false);
        expect(pressed.checkEnd, about).toBe(before.checkEnd);
        expect(pressed.version, about).toEqual(before.version);
        expect(pressed.export, about).toEqual(before.export);
        expect(pressed.more, about).toEqual(before.more);
        await ended();
      }
    } finally {
      await app.close();
    }
  });

  test(`at a group's least width the Check is whole and the tab keeps its title; narrower, the strip gives way in its one order, the Check before the tab, and Stop stays in view (${language})`, async () => {
    test.setTimeout(240_000);
    const { app, window } = await launchOwnAi();
    try {
      await setWindowSize(app, window, 1600, 900);
      await noteToCheck(window, language);
      await setSidebarShown(window, false);
      const groups = window.getByTestId("tab-group");
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      await expect(groups).toHaveCount(2);
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      await expect(groups).toHaveCount(3);
      await expect(groups.nth(2).getByTestId("mind-tab")).toBeFocused();
      for (const index of [0, 1]) {
        const divider = window.getByTestId("group-divider").nth(index);
        await divider.focus();
        for (let press = 0; press < 40; press++) await window.keyboard.press("Shift+ArrowLeft");
        const least = await divider.getAttribute("aria-valuemin");
        expect(Number(least)).toBeGreaterThanOrEqual(GROUP_MIN_WIDTH);
        await expect.poll(() => divider.getAttribute("aria-valuenow")).toBe(least);
      }
      await motionSettled(window);

      // At the least width, once the strips have fitted it: the tab at its least width or wider,
      // with its title whole, and the Check whole.
      await expect(async () => {
        const atLeast = await stripsNow(window);
        for (const [at, strip] of atLeast.slice(0, 2).entries()) {
          const about = `group ${at + 1}: ${JSON.stringify(strip)}`;
          expect(strip.tab?.width ?? 0, about).toBeGreaterThanOrEqual(SHOWN_LEAST_PX - 0.5);
          expect(strip.titleWhole, about).toBe(true);
          expect(strip.checkCut, about).toBe(false);
          expect(strip.othersCut, about).toBe(false);
          expect(strip.check, about).not.toBeNull();
          expect(strip.checkHit, about).toBe(true);
          expect(strip.moreHit, about).toBe(true);
        }
      }).toPass();

      // Narrower, as the window narrows and each group keeps its share.
      const holds = (strips: Awaited<ReturnType<typeof stripsNow>>, width: number) => {
        for (const [at, strip] of strips.entries()) {
          const about = `${width}px, strip ${at + 1}: ${JSON.stringify(strip)}`;
          const tab = strip.tab?.width ?? 0;
          if (tab < SHOWN_LEAST_PX - 0.5) {
            expect(strip.exportShown, about).toBe(false);
            expect(strip.versionShown, about).toBe(false);
            // The Check gave up its word before the tab went under its least width.
            expect(strip.compact, about).toBe(true);
          }
          // The Check gives up its word only once Version and Export have left the row (#4163).
          if (strip.compact) expect(strip.exportShown, about).toBe(false);
          if (!strip.exportShown) expect(strip.versionShown, about).toBe(false);
          // The Note's other controls give up their room, and then the Check its start, only past
          // the tab's icon and ✕, and only once the Check has given up its word.
          if (strip.othersCut || strip.checkCut) {
            expect(tab, about).toBeLessThanOrEqual(strip.chrome + 1);
            expect(strip.compact, about).toBe(true);
            expect(strip.exportShown, about).toBe(false);
          }
          expect(strip.moreHit, about).toBe(true);
          expect(strip.more?.right ?? 0, about).toBeLessThanOrEqual(
            (strip.strip?.right ?? 0) + 0.5,
          );
          if (strip.check && strip.controls) {
            expect(strip.check.right, about).toBeLessThanOrEqual(strip.controls.right + 0.5);
            // Its end stays in view: its number, or while it runs its Stop (checked below).
            if (!strip.stop)
              expect(strip.check.right - 22, about).toBeGreaterThanOrEqual(
                strip.controls.left - 0.5,
              );
          }
          if (strip.plusShown) {
            expect(strip.close?.right ?? 0, about).toBeLessThanOrEqual(
              (strip.plus?.left ?? 0) + 0.5,
            );
            // Its room goes to the Check before the Check is cut (#5058).
            expect(strip.checkCut, about).toBe(false);
          } else expect(strip.compact, about).toBe(true);
        }
      };
      // Three groups merge rather than squeeze: with Windows' window buttons over the last one's
      // strip, that much sooner (#4163).
      const buttons = await groups
        .last()
        .getByTestId("tab-strip")
        .evaluate((strip) => Number.parseFloat(getComputedStyle(strip).paddingRight) - 4);
      const narrowest = 1100 + Math.ceil(buttons);
      for (const width of [1400, 1250, narrowest]) {
        await setWindowSize(app, window, width, 900);
        await expect(groups).toHaveCount(3);
        await motionSettled(window);
        // Once the strips have fitted the new width.
        await expect(async () => holds(await stripsNow(window), width)).toPass();
      }

      // Running in the narrowest groups: Stop whole and in view in every strip.
      const narrowHold = await holdNextCheck();
      await checkNote(window, groups.last());
      await narrowHold.waitHeld();
      await expect(window.getByTestId("note-check-stop")).toHaveCount(3);
      await motionSettled(window);
      await expect(async () => {
        const running = await stripsNow(window);
        holds(running, narrowest);
        for (const [at, strip] of running.entries()) {
          const about = `running, strip ${at + 1}: ${JSON.stringify(strip)}`;
          expect(strip.stopHit, about).toBe(true);
          expect(strip.stop?.left ?? 0, about).toBeGreaterThanOrEqual(
            (strip.controls?.left ?? 0) - 0.5,
          );
          expect(strip.stop?.right ?? 0, about).toBeLessThanOrEqual(
            (strip.controls?.right ?? 0) + 0.5,
          );
        }
      }).toPass();
      await narrowHold.release();
      await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await app.close();
    }
  });
}
