import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { createDataFolder, dismissChatSetup, launchApp, newMind, removeDataFolder } from "./app";

/*
 * One visit to a formula's LaTeX field is one Undo step (#4105): a formula made from the slash
 * menu and typed with pauses goes with one ⌘Z, the query coming back as typed, and ⇧⌘Z brings it
 * back whole; Esc puts the query back and leaves nothing to Undo or Redo, and never takes words
 * typed in the Note while the field was open.
 */

const KINDS = [
  {
    name: "a block formula",
    query: "/math",
    item: "slash-item-math",
    formula: '[data-type="block-math"]',
    typeBefore: async (window: Page) => window.keyboard.type("Tide "),
    line: "Tide /math",
  },
  {
    name: "an inline formula in the middle of a sentence",
    query: "/inline",
    item: "slash-item-inline-math",
    formula: '[data-type="inline-math"]',
    typeBefore: async (window: Page) => {
      await window.keyboard.type("Tide  turns.");
      for (let step = 0; step < " turns.".length; step++) await window.keyboard.press("ArrowLeft");
    },
    line: "Tide /inline turns.",
  },
] as const;

let dataDir: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

/** Types `latex` into the field a character at a time, pausing longer than Undo gathers a step. */
async function typeWithPauses(window: Page, latex: string): Promise<void> {
  for (const character of latex) {
    await window.waitForTimeout(650);
    await window.keyboard.type(character);
  }
}

for (const kind of KINDS) {
  test(`${kind.name} made from the slash menu is one Undo step, and Esc leaves none`, async () => {
    const launched = await launchApp(dataDir);
    app = launched.app;
    const { window } = launched;
    await dismissChatSetup(window);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    const line = editor.locator("p").first();
    const field = window.getByTestId("math-editor");
    const formula = editor.locator(kind.formula);

    await kind.typeBefore(window);
    await window.keyboard.type(kind.query);
    await expect(line).toHaveText(kind.line);
    await expect(window.getByTestId(kind.item)).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    await expect(field).toBeFocused();
    await typeWithPauses(window, "x^2");
    await window.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
    await expect(formula).toHaveAttribute("data-latex", "x^2");

    // The caret is after the formula, and what is typed there is a step of its own.
    await window.keyboard.type("Z");
    const after = kind.query === "/math" ? editor.locator("p").nth(1) : line;
    await expect(after).toContainText("Z");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(after).not.toContainText("Z");
    await expect(formula).toHaveAttribute("data-latex", "x^2");

    // One Undo takes the formula away and puts the query back; Redo brings x^2 back whole.
    await window.keyboard.press("ControlOrMeta+z");
    await expect(formula).toHaveCount(0);
    await expect(line).toHaveText(kind.line);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(formula).toHaveAttribute("data-latex", "x^2");
    await window.keyboard.press("ControlOrMeta+z");
    await expect(line).toHaveText(kind.line);

    // Esc with something typed puts the query back as typed, the caret after it, and leaves no
    // step: Redo does nothing.
    await window.keyboard.press("End");
    if (kind.query !== "/math") {
      for (let step = 0; step < " turns.".length; step++) await window.keyboard.press("ArrowLeft");
    }
    await window.keyboard.press("Backspace");
    await window.keyboard.type(kind.query.at(-1) ?? "");
    await expect(window.getByTestId(kind.item)).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    await expect(field).toBeFocused();
    await typeWithPauses(window, "y");
    await window.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(formula).toHaveCount(0);
    await expect(line).toHaveText(kind.line);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(formula).toHaveCount(0);
    await expect(line).toHaveText(kind.line);
    await window.keyboard.type("Q");
    await expect(line).toHaveText(kind.line.replace(kind.query, `${kind.query}Q`));
  });
}

for (const kind of KINDS) {
  test(`Esc in ${kind.name}'s field keeps words typed in the Note at once after the field wrote`, async () => {
    const launched = await launchApp(dataDir);
    app = launched.app;
    const { window } = launched;
    await dismissChatSetup(window);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    const other = editor.locator("p").first();
    const field = window.getByTestId("math-editor");

    await window.keyboard.type("Other.");
    await window.keyboard.press("Enter");
    await kind.typeBefore(window);
    await window.keyboard.type(kind.query);
    await expect(window.getByTestId(kind.item)).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Enter");
    await expect(field).toBeFocused();
    await window.keyboard.type("x");
    await window.keyboard.press("Shift+Tab");
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
    await window.keyboard.press("End");
    await window.keyboard.type(" Mine.");
    await expect(other).toHaveText("Other. Mine.");
    await expect(field).toHaveCount(1);
    await field.focus();
    await window.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(other).toHaveText("Other. Mine.");
  });
}
