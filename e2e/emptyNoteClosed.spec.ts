import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { allItemByKey, openAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/*
 * #1337: a Note made with New note and closed before anything was put in it goes away, from
 * All, Home and ⌘K, and stays gone after a restart. ⇧⌘T brings the same empty Note back.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const frontId = async (window: Page): Promise<string> => {
  const id = await frontMind(window).getAttribute("data-mind-id");
  if (id === null) throw new Error("No Note is in front.");
  return id;
};

const firstLines = (window: Page): Promise<Record<string, string>> =>
  window.evaluate(async () =>
    Object.fromEntries(
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).map(
        (mind) => [mind.id, mind.autoTitle],
      ),
    ),
  );

const noteIds = (window: Page): Promise<string[]> =>
  window.evaluate(async () =>
    (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).map(
      (mind) => mind.id,
    ),
  );

async function expectListed(window: Page, kept: string, gone: string): Promise<void> {
  await expect.poll(() => noteIds(window)).toContain(kept);
  await expect.poll(() => noteIds(window)).not.toContain(gone);

  await openAll(window);
  await expect(allItemByKey(window, `mind:${kept}`)).toBeVisible();
  await expect(allItemByKey(window, `mind:${gone}`)).toHaveCount(0);

  await window.getByTestId("sidebar-home").click();
  const recent = (id: string) =>
    window.locator(`[data-testid="home-recent-row"][data-mind-id="${id}"]`);
  await expect(recent(kept)).toBeVisible();
  await expect(recent(gone)).toHaveCount(0);

  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  const item = (id: string) =>
    window.locator(`[data-testid="palette-item"][data-key="mind:${id}"]`);
  await expect(item(kept)).toBeVisible();
  await expect(item(gone)).toHaveCount(0);
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("palette-search")).toBeHidden();
}

// protects=a Note made by mistake and closed without a word leaves nothing behind, and ⇧⌘T still brings it back; fails_when=the closed empty Note stays in All, Home or ⌘K, or comes back after a restart (#1337).
test("an empty New note goes away when its tab closes, and ⇧⌘T brings it back", async () => {
  const first = await launchApp(dataDir);
  let window = first.window;
  await dismissChatSetup(window);

  await newMind(window, { title: true });
  await window.keyboard.type("Kept");
  const kept = await frontId(window);
  await newMind(window);
  const empty = await frontId(window);

  await window.keyboard.press("ControlOrMeta+w");
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", kept);
  await expectListed(window, kept, empty);

  await window.keyboard.press("ControlOrMeta+Shift+t");
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", empty);
  await expect(frontMind(window).getByTestId("mind-editor")).toHaveText("");
  await expect.poll(() => noteIds(window)).toContain(empty);

  // Quitting with it open is as closing its tab.
  await first.app.close();
  const second = await launchApp(dataDir);
  window = second.window;
  await expect.poll(() => noteIds(window)).toContain(kept);
  expect(await noteIds(window)).not.toContain(empty);
  await second.app.close();
});

// protects=the fastest hands: one character typed and the tab closed or the app quit at once keeps the Note and the character, and so does one character in its box (#1337); fails_when=the close outruns the keystroke and the Note is discarded, or the character is lost after a restart; no_claim=what the box held, which a restart doesn't keep.
test("one character and an instant close or quit keeps the Note", async () => {
  const first = await launchWithOwnAi(dataDir);
  let window = first.window;
  await dismissChatSetup(window);
  // A Note shows its box once an AI is connected: a stand-in, which nothing here asks.
  await connectOwnAiStandIn(window);

  await newMind(window);
  const closed = await frontId(window);
  await window.keyboard.type("a");
  await window.keyboard.press("ControlOrMeta+w");

  await newMind(window);
  const boxed = await frontId(window);
  await pointAndClick(window, window.locator(`[data-note-ask-input="${boxed}"]`));
  await window.keyboard.type("b");
  await window.keyboard.press("ControlOrMeta+w");

  await newMind(window);
  const quit = await frontId(window);
  await window.keyboard.type("c");
  await first.app.close();

  const second = await launchApp(dataDir);
  window = second.window;
  await expect.poll(() => firstLines(window)).toMatchObject({ [closed]: "a", [quit]: "c" });
  expect(await noteIds(window)).toContain(boxed);
  await second.app.close();
});
