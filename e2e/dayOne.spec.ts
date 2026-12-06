import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  allItem,
  allPage,
  documentInAll,
  documentsInAll,
  expectDocumentTagging,
  openAll,
} from "./all";
import {
  acceptPlainTextKeys,
  askInAssistant,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  leaveFirstOpen,
  linkFolderFromSidebar,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useLocalChatModel,
} from "./app";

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
    documents: "Documents",
    tags: "Tags",
    notes: "Notes",
    examples: "Examples",
    exampleNote: "Draft: credit committee paper",
  },
  "zh-CN": {
    documents: "文档",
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
    const { app, window } = await launchApp(dataDir, { examples: true, home: sources });
    await setWindowSize(app, window, 900, 900);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await addFiles(window, paths);

    // All lists the three, under its Documents filter, and nothing else new: no Linked folders,
    // no Tags.
    await openAll(window);
    await expect(
      window.locator('[data-testid="all-filter"][data-value="documents"]'),
    ).toContainText(words.documents);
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
    const { app, window } = await launchApp(dataDir, {
      examples: true,
      fakeChat: true,
      home: sources,
    });
    await setWindowSize(app, window, 900, 900);
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await addFiles(window, [path]);

    // The note is written from an Answer, as a newcomer does: one Note and one Document.
    const answer = await askInAssistant(window, "How do tides rise?");
    await answer.getByTestId("answer-write-note").click();
    await expect(answer.getByTestId("answer-added-undo")).toBeVisible();
    const noteTitle = "How do tides rise";

    // Under Documents, All shows the Documents (the added one plus the example's two) and no Note;
    // under All, the Note and the example.
    await openAll(window);
    await window.locator('[data-testid="all-filter"][data-value="documents"]').click();
    await expect(documentsInAll(window)).toHaveCount(3);
    await expect(documentInAll(window, "Tides")).toHaveCount(1);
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
    await app.close();
  });
}

test("Undo takes the add on day one back", async () => {
  test.setTimeout(180_000);
  const paths = await threePdfs();
  const { app, window } = await launchApp(dataDir, { examples: true, home: sources });
  await setWindowSize(app, window, 900, 900);
  await dismissChatSetup(window);
  await setLanguage(window, "en");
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
  const { app, window } = await launchApp(dataDir, { examples: true, home: sources });
  await dismissChatSetup(window);
  await setLanguage(window, "en");
  await linkFolderFromSidebar(app, window, folder);

  // Its Folder, made by linking, is the one Folder All filters by, never the example's (#3613).
  await openAll(window);
  await window.getByTestId("all-filter-button").click();
  await expect(window.getByTestId("all-filter-folder")).toHaveText(["Contracts · linked"]);
  await window.keyboard.press("Escape");
  // A Linked folder's file is a Document of the User's own, in All (#2376).
  await expect(documentInAll(window, "Lease")).toHaveCount(1);

  // The steps put away, the rest of the shell comes as it did.
  await leaveFirstOpen(window);
  await expect(window.getByTestId("sidebar-all")).toBeVisible();
});

/** The footer's line for a status, by its label, in the interface's language. */
const statusLabel = (window: Window, id: string) =>
  window.getByTestId("sidebar-status").getByTestId(id).getByTestId("status-label");

/** A chat key saved as this device's, automatic tagging on: no model dialog, no Tag. */
async function tagAutomatically(window: Window, apiKey: string): Promise<string | null> {
  await acceptPlainTextKeys(window);
  return window.evaluate(async (key) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const provider = await core.saveChatProvider({
      kind: "openai",
      apiKey: key,
      modelId: "gpt-6-luna",
    });
    await core.saveLibrarySettings({
      ...(await core.getLibrary()).settings,
      automatic: true,
      turnOn: true,
    });
    return provider.service?.id ?? null;
  }, apiKey);
}

test("with no Tag, a failed tagging still reaches the footer, in English and Chinese (#1942)", async () => {
  test.setTimeout(180_000);
  const file = join(sources, "Invoice 51.txt");
  await writeFile(file, "Invoice 51. The invoice server was unreachable.\n");
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    fakeChat: true,
    home: sources,
  });
  await setWindowSize(app, window, 1440, 900);
  try {
    await setLanguage(window, "en");
    await tagAutomatically(window, "sk-test");
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentTagging(window, "Invoice 51", "failed", { timeout: 60_000 });
    // No Tag of the User's own anywhere: the failure is still the User's to act on.
    await expect(statusLabel(window, "tagging-failed")).toHaveText("1 Document couldn’t be tagged");
    await setLanguage(window, "zh-CN");
    await expect(statusLabel(window, "tagging-failed")).toHaveText("1 个文档未能打标签");
  } finally {
    await app.close();
  }
});

test("with no Tag, a rate limit still reaches the footer, in English and Chinese (#1942)", async () => {
  test.setTimeout(180_000);
  const file = join(sources, "Invoice 61.txt");
  await writeFile(file, "Invoice 61. The invoice server is rate-limited.\n");
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    fakeChat: true,
    home: sources,
  });
  await setWindowSize(app, window, 1440, 900);
  try {
    await setLanguage(window, "en");
    await tagAutomatically(window, "sk-test");
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentTagging(window, "Invoice 61", "waiting-for-provider", { timeout: 60_000 });
    await expect(statusLabel(window, "tagging-rate-limited")).toHaveText(/^Rate limit reached/);
    await setLanguage(window, "zh-CN");
    await expect(statusLabel(window, "tagging-rate-limited")).toHaveText(/^已达到速率上限/);
  } finally {
    await app.close();
  }
});

test("with no Tag, a refused key still reaches the footer, in English and Chinese (#1942)", async () => {
  test.setTimeout(180_000);
  const file = join(sources, "Invoice 71.txt");
  await writeFile(file, "Invoice 71. Amount due: 90 EUR.\n");
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    fakeChat: true,
    home: sources,
  });
  await setWindowSize(app, window, 1440, 900);
  try {
    await setLanguage(window, "en");
    // A key the provider doesn't know is refused as a wrong key is (401).
    await tagAutomatically(window, "sk-refused-a-wrong-key");
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentTagging(window, "Invoice 71", "waiting-for-provider", { timeout: 60_000 });
    await expect(statusLabel(window, "tagging-key-refused")).toHaveText("The key was refused");
    await setLanguage(window, "zh-CN");
    await expect(statusLabel(window, "tagging-key-refused")).toHaveText("密钥被拒绝了");
  } finally {
    await app.close();
  }
});

test("with no Tag, the question before the first Document goes still reaches the footer, in English and Chinese (#1942, #3353)", async () => {
  test.setTimeout(180_000);
  const file = join(sources, "Invoice 81.txt");
  await writeFile(file, "Invoice 81. Amount due: 150 EUR.\n");
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    fakeChat: true,
    home: sources,
  });
  await setWindowSize(app, window, 1440, 900);
  try {
    await setLanguage(window, "en");
    await acceptPlainTextKeys(window);
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.saveChatProvider({ kind: "openai", apiKey: "sk-test", modelId: "gpt-6-luna" });
    });
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentTagging(window, "Invoice 81", "off", { timeout: 60_000 });
    await expect(statusLabel(window, "sort-consent")).toHaveText("1 to tag");
    await setLanguage(window, "zh-CN");
    await expect(statusLabel(window, "sort-consent")).toHaveText("1 个待打标签");
  } finally {
    await app.close();
  }
});

test("an example's stored Organize assignment owes no progress on restart (#1942)", async () => {
  test.setTimeout(240_000);
  const launch = () => launchApp(dataDir, { examples: true, fakeChat: true, home: sources });
  const first = await launch();
  try {
    // Organize on, with a Folder to file into and a model: a Document waiting to be filed is work.
    await acceptPlainTextKeys(first.window);
    await first.window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const provider = await core.saveChatProvider({
        kind: "openai",
        apiKey: "sk-test",
        modelId: "gpt-6-luna",
      });
      await core.createLibraryGroup({ name: "Invoices", description: "Invoices" });
      await core.saveLibrarySettings({
        classifier: {
          kind: "chat",
          choice: { providerId: provider.id, modelId: "gpt-6-luna" },
        },
        automatic: true,
        turnOn: true,
      });
    });
    // The example's Documents are copied in as the app starts: wait for the first.
    const exampleDocuments = () =>
      first.window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const examples = await core.getExamples();
        if (examples.linkedFolderId === null) return [];
        return core.listDocuments({ linkedFolderId: examples.linkedFolderId });
      });
    await expect
      .poll(async () => (await exampleDocuments()).length, { timeout: 60_000 })
      .toBeGreaterThan(0);
    const [example] = await exampleDocuments();
    if (!example) throw new Error("The example has no Document.");
    // As an earlier version left it: waiting to be filed, and never worked on again.
    const exampleId = await first.window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      // Organize leaves the example's Documents alone, so it has no assignment to put back.
      const held = (await core.getLibrary()).assignments.find((each) => each.documentId === id);
      if (held) throw new Error("The example has an assignment already.");
      await core.restoreAssignment(
        id,
        {
          assignment: {
            groupId: null,
            source: "automatic",
            status: "pending",
            error: null,
            model: null,
          },
          tagging: null,
        },
        { assignment: null, tagging: null },
      );
      return id;
    }, example.id);
    await first.app.close();

    const again = await launch();
    await setWindowSize(again.app, again.window, 1440, 900);
    try {
      await leaveFirstOpen(again.window);
      // One of the User's own, which Organize works on after the restart and can't finish: the
      // model stays unreachable, so the run ends in a failure the footer keeps saying.
      const own = join(sources, "Note 1.txt");
      await writeFile(own, "Note 1. The tide server stays unreachable.\n");
      await again.window.getByTestId("add-documents-input").setInputFiles([own]);
      // The assignments as the core keeps them, not a line that is up only while Organize works.
      const assignments = () =>
        again.window.evaluate(async (exampleOne) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const { assignments } = await core.getLibrary();
          const statusOf = (id: string) =>
            assignments.find((each) => each.documentId === id)?.status ?? null;
          const owned = await core.listDocuments({ linkedFolderId: null });
          return { own: owned.map((each) => statusOf(each.id)), example: statusOf(exampleOne) };
        }, exampleId);
      await expect
        .poll(assignments, { timeout: 60_000 })
        .toEqual({ own: ["failed"], example: "pending" });
      // The footer shows Organize's lines, and the example's waiting assignment adds none to them:
      // its "Organizing" line would sit behind "+N".
      await expect(statusLabel(again.window, "organization-attention")).toHaveText(
        "Needs attention",
      );
      await expect(
        again.window.getByTestId("sidebar-status").getByTestId("status-more"),
      ).toHaveCount(0);
      await expect(again.window.getByTestId("sidebar")).not.toContainText("Organizing");
    } finally {
      await again.app.close();
    }
  } finally {
    await first.app.close().catch(() => undefined);
  }
});
