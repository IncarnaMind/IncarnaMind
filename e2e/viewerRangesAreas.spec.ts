import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreApi } from "../src/core/api";
import { xlsxOf } from "../tests/helpers/office";
import { openDocumentBeside } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stubClipboard,
} from "./app";

/*
 * Selecting a range of cells in a sheet (#118), a whole slide, or an area of a page:
 * each goes into the composer as its own chip, its Citation is checked where the User
 * picked it, and Add to note and Copy put the cells in the note or on the clipboard.
 */

const REVENUE = xlsxOf([
  {
    name: "Revenue",
    rows: [
      ["Revenue by segment"],
      ["£m, unaudited"],
      [],
      ["", "Q1", "Q2", "Q3", "9 months"],
      ["2025"],
      [],
      ["Stores", 1412, 1438, 1446, 4296],
      ["Online", 318, 326, 341, 985],
      ["Wholesale", 96, 98, 101, 295],
      [],
      ["2026"],
      ["Stores", 1431, 1452, 1470, 4353],
      ["Online", 352, 361, 329, 1042],
      ["Wholesale", 99, 97, 92, 288],
    ],
  },
]);

/** A cell that would be markup if the copy wrote its own HTML. */
const ESCAPING = xlsxOf([
  {
    name: "Cells",
    rows: [
      ["Head", "Value"],
      ["<b>x</b>", "1"],
    ],
  },
]);

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

interface Setup {
  app: Awaited<ReturnType<typeof launchApp>>["app"];
  window: Page;
}

/** The app with the scripted model, a new Mind, and the files added and read. */
async function setUp({
  files,
  model = true,
  localModel,
  language = "en",
  textOnly = false,
  mind = true,
}: {
  files: { name: string; bytes: Uint8Array | Buffer }[];
  model?: boolean;
  /** The local model to set up, when it isn't the fake one: an unknown one, say. */
  localModel?: string;
  language?: "en" | "zh-CN";
  textOnly?: boolean;
  mind?: boolean;
}): Promise<Setup> {
  const paths: string[] = [];
  for (const file of files) {
    const path = join(sources, file.name);
    await writeFile(path, file.bytes);
    paths.push(path);
  }
  const { app, window } = await launchApp(dataDir, { fakeChat: true, home });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  if (textOnly) {
    // A catalog model that reads text alone: the area chip says it can't be used.
    await acceptPlainTextKeys(window);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreApi }).incarnamind;
      await bridge.saveChatProvider({
        kind: "openai",
        apiKey: "sk-proj-a-made-up-key",
        modelId: "gpt-4",
      });
    });
  } else if (model) {
    await connectLocalChatModel(window, localModel);
  }
  await setLanguage(window, language);
  await addDocuments(window, paths);
  await expectReadyDocuments(window, paths.length);
  if (mind) {
    await newMind(window);
    await window.keyboard.type("Ranges");
  }
  return { app, window };
}

/** Opens the Document beside the active Mind. */
async function openDocument(window: Page, name: RegExp | string): Promise<void> {
  await openDocumentBeside(window, name);
}

const cell = (window: Page, reference: string) =>
  window.getByTestId("viewer-grid").locator(`td[data-ref="${reference}"]`);

/** Drags from one cell to another, as selecting a range of cells does. */
async function dragCells(window: Page, from: string, to: string): Promise<void> {
  const target = cell(window, to);
  await expect(target).toBeVisible();
  await motionSettled(window);
  const start = await cell(window, from).boundingBox();
  const end = await target.boundingBox();
  if (!start || !end) throw new Error("A cell to select isn't in view.");
  await window.mouse.move(start.x + 6, start.y + 6, { steps: 4 });
  await window.mouse.down();
  await window.mouse.move(end.x + end.width - 6, end.y + end.height - 6, { steps: 12 });
  await window.mouse.up();
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
}

test("Add to note puts the range in the note as a table, and Copy gives TSV with the header row", async () => {
  const { window } = await setUp({ files: [{ name: "Revenue.xlsx", bytes: REVENUE }] });
  await openDocument(window, /Revenue/);
  await dragCells(window, "B12", "E14");

  const copied = await stubClipboard(window);
  await pointAndClick(window, window.getByTestId("viewer-selection-add"));
  const table = window
    .locator('[data-testid="mind-pane"]:visible')
    .locator(".mind-editor table")
    .first();
  await expect(table).toBeVisible();
  await expect(table.locator("th").first()).toHaveText("Q1");
  await expect(table).toContainText("1431");
  const citation = window
    .locator('[data-testid="mind-pane"]:visible')
    .getByTestId("citation-chip")
    .first();
  await expect(citation).toHaveAttribute("data-check", "found");
  await expect(citation).toHaveAttribute("aria-label", /rows 12–14/);

  await openDocument(window, /Revenue/);
  await dragCells(window, "B12", "E14");
  await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
  await expect(window.getByTestId("copied-line")).toContainText("Copied as TSV, with its citation");
  const lines = (await copied())["text/plain"]?.split("\n") ?? [];
  expect(lines.slice(0, 4)).toEqual([
    "Q1\tQ2\tQ3\t9 months",
    "1431\t1452\t1470\t4353",
    "352\t361\t329\t1042",
    "99\t97\t92\t288",
  ]);
  expect(lines).toContain("Sources");
  expect(lines.at(-1)).toMatch(/\[1\] Revenue, Revenue, rows 12–14/);
});

test("copying a range escapes its cells and pastes back as a Citation", async () => {
  const { window } = await setUp({ files: [{ name: "Cells.xlsx", bytes: ESCAPING }] });
  await openDocument(window, /Cells/);
  const copied = await stubClipboard(window);
  await dragCells(window, "A1", "B2");
  await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
  await expect(window.getByTestId("copied-line")).toContainText("Copied as TSV, with its citation");

  const stored = await copied();
  const html = stored["text/html"] ?? "";
  expect(html).toContain("<table");
  expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  expect(html).not.toContain("<b>x</b>");
  expect(html).toContain("Cells");

  // Pasted into a Note, it comes back as a table with its Citation: the schema and footnotes, as
  // Copy with citation does for words.
  const editor = window.locator('[data-testid="mind-pane"]:visible').getByTestId("mind-editor");
  await editor.click();
  await window.evaluate(
    ({ html, text }) => {
      const pane = [...document.querySelectorAll<HTMLElement>('[data-testid="mind-pane"]')].find(
        (each) => each.getBoundingClientRect().width > 0,
      );
      const target = pane?.querySelector<HTMLElement>('[data-testid="mind-editor"]');
      if (!target) throw new Error("The Note isn't open.");
      const data = new DataTransfer();
      data.setData("text/html", html);
      data.setData("text/plain", text);
      (document.activeElement ?? target).dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    },
    { html, text: stored["text/plain"] ?? "" },
  );

  const note = window.locator('[data-testid="mind-pane"]:visible');
  await expect(note.locator(".mind-editor table").first()).toContainText("<b>x</b>");
  await expect(note.getByTestId("citation-chip").first()).toHaveAttribute("data-check", "found");
  await expect(note.getByTestId("citation-chip").first()).toHaveAttribute("aria-label", /rows 1–2/);
});
