import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { allItem, allPage, documentInAll, documentsInAll, openAll } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  leaveFirstOpen,
  linkFolderFromSidebar,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/**
 * Day one (#1942): a newcomer's Documents are listed in All beside the example,
 * with Linked folders and Tags named only once one helps. All is in the sidebar
 * from the first open, even while the first open's steps show (#2376, #4169).
 */
const SHOTS = process.env.DAY_ONE_SHOTS;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const WORDS = {
  en: {
    added: "Added by you",
    tags: "Tags",
    notes: "Notes",
    examples: "Examples",
    exampleNote: "Draft: credit committee paper",
  },
  "zh-CN": {
    added: "你添加的",
    tags: "标签",
    notes: "笔记",
    examples: "示例",
    exampleNote: "授信委员会报告（草稿）",
  },
} as const;

const PDFS = ["Tides.pdf", "Seabirds.pdf", "Ledger.pdf"];

async function threePdfs(): Promise<string[]> {
  const written: string[] = [];
  for (const name of PDFS) {
    const path = join(sources, name);
    await writeFile(
      path,
      buildPdf([{ lines: [`${name} says the tide tables are read every spring.`] }]),
    );
    written.push(path);
  }
  return written;
}

type Window = Awaited<ReturnType<typeof launchApp>>["window"];

/** How many of the three PDFs' Documents are live (or read), by their shown names. */
const countPdfs = (window: Window, status?: "ready") =>
  window.evaluate(
    async (wanted: { names: string[]; status?: string }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listDocuments()).filter(
        (each) =>
          wanted.names.includes(each.name) &&
          (wanted.status === undefined || each.status === wanted.status),
      ).length;
    },
    { names: PDFS.map((name) => name.replace(".pdf", "")), status },
  );

/** Adds files through the page's own input, as a drop does, and waits for them to be read. */
async function addFiles(window: Window, paths: string[]): Promise<void> {
  await window.getByTestId("add-documents-input").setInputFiles(paths);
  await expect.poll(() => countPdfs(window, "ready"), { timeout: 60_000 }).toBe(paths.length);
}

async function shot(window: Window, name: string): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await window.screenshot({ path: join(SHOTS, `${name}.png`) });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`day one, All lists the User's Documents and nothing new but the example (${language})`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const paths = await threePdfs();
    const { app, window } = await launchApp(dataDir, {
      examples: true,
      home: sources,
    });
    await setWindowSize(app, window, 900, 900);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await assertNoBuiltInChatModel(window);
    await addFiles(window, paths);

    // All lists the three, under its Added by you filter, and nothing else new: no Linked folders,
    // no Tags.
    await openAll(window);
    await expect(window.locator('[data-testid="all-filter"][data-value="added"]')).toContainText(
      words.added,
    );
    for (const name of PDFS) {
      await expect(documentInAll(window, name.replace(".pdf", ""))).toHaveCount(1);
    }
    await expect(window.getByTestId("sidebar-all")).toBeVisible();
    await expect(window.locator("[data-linked-folder-id]")).toHaveCount(0);
    // And nothing asks for a model for Tags, or names them at all.
    for (const id of ["tagging-waiting", "tagging-stopped", "tagging-failed"]) {
      await expect(window.getByTestId(id)).toHaveCount(0);
    }
    await expect(window.getByTestId("sidebar")).not.toContainText(words.tags);
    await shot(window, `day-one-${language}-900`);

    await setWindowSize(app, window, 1600, 1000);
    // The three added Documents plus the example's two.
    await expect(documentsInAll(window)).toHaveCount(PDFS.length + 2);
    await shot(window, `day-one-${language}-1600`);
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a Note from an Answer is a Note in All, apart from its Documents (${language})`, async () => {
    test.setTimeout(180_000);
    const words = WORDS[language];
    const path = join(sources, "Tides.pdf");
    await writeFile(
      path,
      buildPdf([{ lines: ["The Moon raises two bulges of water on the Earth."] }]),
    );
    const bin = await createDataFolder();
    const scenarioDir = await createDataFolder();
    const shim = await installOwnAiDriverShim(bin);
    const { app, window } = await launchApp(dataDir, {
      examples: true,
      home: sources,
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, 900, 900);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addFiles(window, [path]);

      const noteTitle = "How do tides rise";
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "note",
        entries: [
          {
            text: `# ${noteTitle}\n\nThe Moon raises two bulges of water on the Earth.`,
          },
        ],
        reply: "Added to the Note.",
      });

      // The note is written by asking from Home, as a newcomer does: one Note and one Document.
      await window.getByTestId("sidebar-home").click();
      const input = window.getByTestId("home-ask-input");
      await expect(input).toBeVisible();
      await input.fill("How do tides rise?");
      await input.press("Enter");
      await expect(frontMind(window)).toContainText("The Moon raises two bulges", {
        timeout: 30_000,
      });
      await expect(window.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 15_000 });

      // Under Added by you, All shows the User's Documents and Notes; Made by AI holds none.
      await openAll(window);
      await window.locator('[data-testid="all-filter"][data-value="added"]').click();
      await expect(documentsInAll(window)).toHaveCount(3);
      await expect(documentInAll(window, "Tides")).toHaveCount(1);
      await expect(allItem(window, noteTitle)).toHaveCount(1);
      await expect(allItem(window, words.exampleNote)).toHaveCount(1);
      await window.locator('[data-testid="all-filter"][data-value="ai"]').click();
      await expect(allPage(window).locator('[data-kind="note"]')).toHaveCount(0);
      await window.locator('[data-testid="all-filter"][data-value="all"]').click();
      await expect(allItem(window, noteTitle)).toHaveCount(1);
      await expect(allItem(window, words.exampleNote)).toHaveCount(1);
      await shot(window, `day-one-note-${language}-900`);

      // At 1,600 px too, and the Note is in ⌘K.
      await setWindowSize(app, window, 1600, 1000);
      await expect(allItem(window, noteTitle)).toHaveCount(1);
      await shot(window, `day-one-note-${language}-1600`);
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(noteTitle);
      await expect(
        window
          .locator('[data-testid="palette-group"][data-group="minds"]')
          .getByTestId("palette-item")
          .filter({ hasText: noteTitle }),
      ).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("palette")).toHaveCount(0);
    } finally {
      await app.close();
      await removeDataFolder(bin);
      await removeDataFolder(scenarioDir);
    }
  });
}

test("Undo takes the add on day one back", async () => {
  test.setTimeout(180_000);
  const paths = await threePdfs();
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    home: sources,
  });
  await setWindowSize(app, window, 900, 900);
  await dismissChatSetup(window);
  await setLanguage(window, "en");
  await assertNoBuiltInChatModel(window);
  await addFiles(window, paths);
  await openAll(window);
  await expect(documentsInAll(window)).toHaveCount(PDFS.length + 2);

  await window.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => countPdfs(window)).toBe(0);
  // With nothing of the User's left, All stays in the sidebar, with the example alone.
  await expect(window.getByTestId("sidebar-all")).toBeVisible();
  for (const name of PDFS) {
    await expect(documentInAll(window, name.replace(".pdf", ""))).toHaveCount(0);
  }

  // Added again, each is listed once.
  await addFiles(window, paths);
  for (const name of PDFS) {
    await expect(documentInAll(window, name.replace(".pdf", ""))).toHaveCount(1);
  }
});

test("a Linked folder of the User's own is its Folder only, never the example's, and its Document is in All (#1942, #2376, #3613)", async () => {
  test.setTimeout(180_000);
  const folder = join(sources, "Contracts");
  await mkdir(folder);
  await writeFile(join(folder, "Lease.txt"), "The lease term is five years.\n");
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    home: sources,
  });
  await dismissChatSetup(window);
  await setLanguage(window, "en");
  await assertNoBuiltInChatModel(window);
  await linkFolderFromSidebar(app, window, folder);

  // Its Folder, made by linking, is the one Folder All filters by, never the example's (#3613).
  await openAll(window);
  await window.getByTestId("all-filter-button").click();
  await expect(window.getByTestId("all-filter-folder")).toHaveText([
    "Contracts · linked",
    "Not in a Folder",
  ]);
  await window.keyboard.press("Escape");
  // A Linked folder's file is a Document of the User's own, in All (#2376).
  await expect(documentInAll(window, "Lease")).toHaveCount(1);

  // The steps put away, the rest of the shell comes as it did.
  await leaveFirstOpen(window);
  await expect(window.getByTestId("sidebar-all")).toBeVisible();
});
