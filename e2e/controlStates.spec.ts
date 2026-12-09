import { expect, type Page, test } from "@playwright/test";
import {
  createDataFolder,
  focusRingShows,
  launchApp,
  nameMind,
  newMind,
  paintOf,
  pointAt,
  removeDataFolder,
  scaleOf,
  setWindowSize,
  tabTo,
  tokenColor,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

/*
 * Every control answers hover, press and keyboard focus (#2731): a sidebar row or a tab steps its
 * surface on hover and once more on press, the Send button scales to 98% on press (and only then),
 * and the sidebar's resize handle shows the focus ring when a key reaches it.
 * Motion is the stylesheet's instant state, with no transition of its own.
 */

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

const lightness = (colour: string) => {
  const channels = colour.match(/[\d.]+/g)?.map(Number) ?? [];
  return (channels[0] ?? 0) + (channels[1] ?? 0) + (channels[2] ?? 0);
};

async function twoNotes(window: Page): Promise<void> {
  await newMind(window);
  await nameMind(window, "Tides");
  await newMind(window);
  await nameMind(window, "Moon");
}

test("a sidebar row steps its surface on hover and once more on press", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await twoNotes(window);
    const row = window.getByTestId("sidebar-all").locator("..");
    await expect(row).toBeVisible();
    await window.mouse.move(0, 0);
    const resting = (await paintOf(row)).background;

    await pointAt(window, row);
    await expect
      .poll(async () => (await paintOf(row)).background)
      .toBe(await tokenColor(window, "--color-row-hover"));
    const hovered = (await paintOf(row)).background;
    expect(hovered).not.toBe(resting);

    await window.mouse.down();
    await expect
      .poll(async () => (await paintOf(row)).background)
      .toBe(await tokenColor(window, "--color-press"));
    const pressed = (await paintOf(row)).background;
    expect(lightness(pressed), "pressed is a step past hovered").toBeLessThan(lightness(hovered));
    await window.mouse.up();
  } finally {
    await app.close();
  }
});

test("a tab steps its surface on hover and once more on press", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await twoNotes(window);
    const inner = window.getByRole("tab", { selected: false }).first().locator(".tab-inner");
    await expect(inner).toBeVisible();
    await window.mouse.move(0, 0);
    const resting = (await paintOf(inner)).background;

    await pointAt(window, inner);
    await expect
      .poll(async () => (await paintOf(inner)).background)
      .toBe(await tokenColor(window, "--color-tab-hover"));
    const hovered = (await paintOf(inner)).background;
    expect(hovered).not.toBe(resting);

    await window.mouse.down();
    await expect
      .poll(async () => (await paintOf(inner)).background)
      .toBe(await tokenColor(window, "--color-tab-press"));
    const pressed = (await paintOf(inner)).background;
    expect(lightness(pressed), "pressed is a step past hovered").toBeLessThan(lightness(hovered));
    await window.mouse.move(0, 0);
    await window.mouse.up();
  } finally {
    await app.close();
  }
});

test("the Note's own-AI Send button darkens on hover and scales to 98% only while it is pressed", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, { home: homeDir, ownAi: shim });
  try {
    await setWindowSize(app, window, 1440, 900);
    await connectOwnAiStandIn(window);
    await newMind(window);
    const input = window.getByTestId("note-ask-input");
    await input.click();
    await expect(input).toBeFocused();
    await window.keyboard.type("Is anyone there?");
    const send = window.getByTestId("note-ask-send");
    await expect(send).toBeEnabled();
    const transform = () => send.evaluate((element) => getComputedStyle(element).transform);
    await window.mouse.move(0, 0);
    const resting = (await paintOf(send)).background;
    expect(await transform()).toBe("none");

    await pointAt(window, send);
    await expect
      .poll(async () => (await paintOf(send)).background)
      .toBe(await tokenColor(window, "--color-ink-strong"));
    expect((await paintOf(send)).background).not.toBe(resting);
    expect(await transform(), "hover alone doesn't scale it").toBe("none");

    await window.mouse.down();
    await expect.poll(async () => scaleOf(await transform())).toBeCloseTo(0.98, 2);
    // Let go away from the button: pressing it was all this checks.
    await window.mouse.move(0, 0);
    await window.mouse.up();
    await expect.poll(transform).toBe("none");
  } finally {
    await app.close();
  }
});

test("the sidebar's resize handle shows the focus ring when a key reaches it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    const handle = window.getByTestId("sidebar-resize");
    await expect(handle).toBeVisible();
    await tabTo(window, handle, 120);
    expect(await focusRingShows(window), "sidebar-resize shows the ring").toBe(true);
    // The ring is the handle's own: a 2px accent outline, as every control's, not only a hairline.
    await handle.focus();
    const outline = await handle.evaluate((element) => {
      const style = getComputedStyle(element);
      return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
    });
    expect(outline).toEqual({ style: "solid", width: 2 });
  } finally {
    await app.close();
  }
});
