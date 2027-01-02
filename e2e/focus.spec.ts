import { expect, type Locator, type Page, test } from "@playwright/test";
import { createDataFolder, launchApp, leaveFirstOpen, openExample, removeDataFolder } from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

let dataDir: string;
let binDir: string;
let homeDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  binDir = await createDataFolder();
  homeDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(binDir);
  await removeDataFolder(homeDir);
});

/** A Tab stop: what it is, where it is, and whether its focus shows. */
interface Stop {
  what: string;
  where: "sidebar" | "mind" | "settings" | "other";
  shows: boolean;
}

/**
 * Presses Tab, as a person does, and reads where the focus went. It shows when
 * the control has DESIGN.md's focus ring (a solid accent outline, 2px; 1px
 * around a text field, whose edge turns blue too), or, in the Mind's text and
 * title, the caret. A pane divider turns blue instead, and the gap before the
 * card shows the ring's line.
 */
async function pressTab(window: Page): Promise<Stop | null> {
  await window.keyboard.press("Tab");
  return window.evaluate(async () => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return null;
    // As it looks once its colours have faded in (a button's 80ms; the Note ask box's edge).
    const askBox = element.closest(".note-ask-box");
    const fading = [
      ...element.getAnimations({ subtree: true }),
      ...(askBox?.getAnimations() ?? []),
    ].filter((each) => {
      return each instanceof CSSTransition;
    });
    await Promise.all(fading.map((each) => each.finished.catch(() => undefined)));
    const probe = document.createElement("span");
    probe.style.color = "var(--color-accent)";
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const ringOn = (target: Element | null, width: number) => {
      if (!target) return false;
      const style = getComputedStyle(target);
      return (
        style.outlineStyle === "solid" &&
        Number.parseFloat(style.outlineWidth) >= width &&
        style.outlineColor === accent
      );
    };
    const caret = element.isContentEditable;
    const field = element.matches("textarea, select, input:not([type=radio], [type=checkbox])");
    const shows =
      caret ||
      ringOn(element, field ? 1 : 2) ||
      // A sidebar row's main button leaves its ring to the row, which draws it round the whole row.
      (element.matches(".row-main") && ringOn(element.closest(".group"), 2)) ||
      // A tab draws its ring on its inner shape.
      (element.matches(".tab") && ringOn(element.querySelector(".tab-inner"), 2)) ||
      // A pane's divider, a 1px rule, turns blue and shows its grip; the 8px gap before the
      // card draws the ring's 2px line down its middle instead.
      (element.matches(".pane-divider") &&
        (getComputedStyle(element).backgroundColor === accent ||
          (element.matches(".pane-divider--gap") &&
            getComputedStyle(element).backgroundImage.includes(accent) &&
            getComputedStyle(element).backgroundSize.startsWith("2px")))) ||
      // The Note foot's own-AI input: the box's edge darkens to rule-strong on focus.
      (element.matches(".note-ask-input-text") &&
        askBox !== null &&
        (() => {
          const ruleProbe = document.createElement("span");
          ruleProbe.style.color = "var(--color-rule-strong)";
          document.body.append(ruleProbe);
          const ruleStrong = getComputedStyle(ruleProbe).color;
          ruleProbe.remove();
          return getComputedStyle(askBox).borderTopColor === ruleStrong;
        })());
    const label =
      element.getAttribute("aria-label") ||
      element.getAttribute("title") ||
      (element.textContent ?? "").trim().slice(0, 40);
    const testId = element.closest("[data-testid]")?.getAttribute("data-testid") ?? "";
    const where = element.closest('[data-testid="settings"]')
      ? "settings"
      : element.closest('[data-testid="sidebar"]')
        ? "sidebar"
        : element.closest('[data-testid="tab-groups"]')
          ? "mind"
          : "other";
    return {
      what: `${element.tagName.toLowerCase()} [${testId}] "${label}"`,
      where,
      shows,
    } satisfies Stop;
  });
}

/** Tabs from the top until the focus comes round again (or `max` stops), reading each stop. */
async function tabRound(window: Page, max: number): Promise<Stop[]> {
  await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const stops: Stop[] = [];
  for (let step = 0; step < max; step++) {
    const stop = await pressTab(window);
    if (!stop) continue;
    if (stops.length > 0 && stop.what === stops[0]?.what) break;
    stops.push(stop);
  }
  return stops;
}

/** Slides the mouse onto an element, in steps, and clicks it. */
async function pointAndClick(window: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await window.mouse.move(x, y, { steps: 8 });
  await window.mouse.click(x, y);
}

test("every Tab stop in a Mind, the sidebar and Settings shows the blue focus ring", async () => {
  // The example Mind is a working one with checked Citations; connect the own-AI stand-in so
  // the Note foot shows its own-AI input and model control with no built-in model set up.
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, { examples: true, home: homeDir, ownAi: shim });
  await connectOwnAiStandIn(window);
  await openExample(window);
  await leaveFirstOpen(window);
  await expect(window.getByTestId("note-ask-input")).toBeVisible();
  const checks = window
    .getByTestId("mind-pane")
    .getByTestId("mind-editor")
    .getByTestId("citation-chip");
  await expect(checks.nth(1)).toHaveAttribute("data-check", "found", { timeout: 30_000 });

  const stops = await tabRound(window, 120);
  expect(stops.filter((stop) => stop.where === "sidebar").length).toBeGreaterThan(5);
  expect(stops.filter((stop) => stop.where === "mind").length).toBeGreaterThan(5);
  expect(stops.filter((stop) => !stop.shows).map((stop) => stop.what)).toEqual([]);

  // Settings, opened with the mouse and gone through with the keyboard.
  await pointAndClick(window, window.getByTestId("sidebar-footer").getByRole("button").last());
  const settings = window.getByTestId("settings");
  await expect(settings).toBeVisible();
  const settingsStops = await tabRound(window, 40);
  expect(settingsStops.filter((stop) => stop.where === "settings").length).toBeGreaterThan(5);
  expect(settingsStops.filter((stop) => !stop.shows).map((stop) => stop.what)).toEqual([]);
  await app.close();
});
