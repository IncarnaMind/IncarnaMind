import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge, DocumentStatus } from "../src/core/api";
import { lockedPdf } from "../tests/helpers/lockedPdf";
import { buildPdf } from "../tests/helpers/pdf";
import { openAll } from "./all";
import {
  checkCard,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
} from "./app";
import {
  assertNoBuiltInChatModel,
  checkSelectionOnOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
} from "./ownAiStandIn";
import { launchAndSetUp } from "./unreadFilesSetup";

/**
 * Unreadable files in scope (#740, #4670):
 * - All lists every unreadable file with its reason and opens Documents from the list, in EN and zh-CN.
 * - Check against Documents lists unreadable files in its scope with their reasons at 900px and 1600px, in EN and zh-CN.
 * - A check in a Folder discovers a sibling unreadable file when a Document beside it is filed in, and drops it when filed out.
 * - A scan with unread pages offers Read with OCR, which retries reading it.
 * - Nothing shows in All or Checks when everything in scope was read.
 */

let dataDir: string;
let library: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  library = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(library);
});

const FILES: Record<string, string | Uint8Array> = {
  "Tides.txt": "Spring tides happen at new moon and at full moon.\n",
  "Old/Contract.doc": "binary",
  "Locked.pdf": lockedPdf(["Harbour fees rise in May."], "harbour"),
  "Scan.pdf": buildPdf([{ image: true }]),
};

const BESIDE: Record<string, string> = {
  "Old/Tides.txt": "Spring tides happen at new moon and at full moon.\n",
  "Old/Contract.doc": "binary",
  "Quiet/Lamps.txt": "The harbour lamps were lit at dusk.\n",
};

const SENTENCE = "Spring tides happen at new and full moon.";

const WORDS = {
  en: {
    count: "3 files couldn’t be read",
    reasons: [
      ["Contract.doc", /Format not read yet \(\.doc\)/],
      ["Locked.pdf", /Locked with a password/],
      ["Scan.pdf", /A scan with no text that could be recognized/],
    ],
  },
  "zh-CN": {
    count: "3 个文件未能读取",
    reasons: [
      ["Contract.doc", /暂不支持此格式（\.doc）/],
      ["Locked.pdf", /已加密/],
      ["Scan.pdf", /扫描件，未识别出文字/],
    ],
  },
} as const;

async function writeFiles(files: Record<string, string | Uint8Array>): Promise<void> {
  for (const [name, contents] of Object.entries(files)) {
    const path = join(library, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, contents);
  }
}

async function linkAndWait(window: Page): Promise<void> {
  await window.evaluate(async (path) => {
    await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addLinkedFolder(path);
  }, library);
  await expect
    .poll(
      () =>
        window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const [linked] = await bridge.listLinkedFolders();
          const documents = await bridge.listDocuments();
          return (
            linked?.status === "watching" &&
            documents.length > 0 &&
            documents.every((each) => each.status !== "queued" && each.status !== "extracting")
          );
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
}

async function startWithOwnAi(
  language: "en" | "zh-CN",
  files: Record<string, string | Uint8Array> = FILES,
) {
  await writeFiles(files);
  return launchAndSetUp(
    () => launchWithOwnAi(dataDir, { home: library }),
    async ({ app, window }) => {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await linkAndWait(window);
      await newMind(window);
    },
  );
}

async function expectReasonsInside(
  list: Locator,
  frame: Locator,
  language: "en" | "zh-CN",
  app: Awaited<ReturnType<typeof launchApp>>["app"],
  window: Page,
): Promise<void> {
  const rows = list.getByTestId("unread-file");
  await expect(rows).toHaveCount(3);
  for (const [file, reason] of WORDS[language].reasons) {
    await expect(rows.filter({ hasText: file })).toHaveText(reason);
  }
  await expect(rows.filter({ hasText: "Contract.doc" })).toHaveAttribute("data-reason", "format");
  await expect(rows.filter({ hasText: "Locked.pdf" })).toHaveAttribute("data-reason", "password");
  await expect(rows.filter({ hasText: "Scan.pdf" })).toHaveAttribute("data-reason", "scan");
  for (const width of [900, 1600]) {
    await setWindowSize(app, window, width, 900);
    const box = await frame.boundingBox();
    for (const row of await rows.all()) {
      const rowBox = await row.boundingBox();
      expect(
        rowBox && box && rowBox.x >= box.x - 1 && rowBox.x + rowBox.width <= box.x + box.width + 1,
      ).toBe(true);
    }
  }
}

async function typeAndCheckSentence(
  window: Page,
  language: "en" | "zh-CN",
  replace = false,
): Promise<void> {
  const editor = window.getByTestId("mind-editor").filter({ visible: true });
  await editor.click();
  if (replace) {
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.press("Backspace");
    await expect(window.getByTestId("claim-mark")).toHaveCount(0);
  }
  await window.keyboard.type(SENTENCE);
  const line = editor.locator(":scope > p").first();
  await expect(line).toHaveText(SENTENCE);
  await slideSelect(window, line, "Spring tides", { line, words: "full moon." });
  await checkSelectionOnOwnAi(window, language);
  await expect(window.getByTestId("claim-mark")).toHaveCount(1, { timeout: 30_000 });
  await expect(window.getByTestId("claim-mark")).not.toHaveAttribute("data-check", "checking", {
    timeout: 30_000,
  });
  await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`All lists every file that couldn’t be read with its reason, and a Document’s name opens it (${language})`, async () => {
    test.setTimeout(120_000);
    await writeFiles(FILES);
    const { app, window } = await launchApp(dataDir, { home: library });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await linkAndWait(window);

      await openAll(window);
      const unread = window.getByTestId("all-unread");
      await expect(unread).toContainText(WORDS[language].count);
      await expect(unread.getByTestId("unread-file")).toHaveCount(0);
      await unread.getByTestId("all-unread-show").click();
      await expectReasonsInside(unread, window.getByTestId("all-page"), language, app, window);

      const rows = unread.getByTestId("unread-file");
      await expect(rows.getByTestId("unread-file-open")).toHaveText(["Locked.pdf", "Scan.pdf"]);
      await expect(rows.getByTestId("unread-file-ocr")).toHaveCount(0);
      await rows.filter({ hasText: "Scan.pdf" }).getByTestId("unread-file-open").click();
      await expect(window.getByTestId("viewer-title")).toHaveText("Scan");
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`Check against Documents says which files in its scope couldn’t be read, and why (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await startWithOwnAi(language);
    try {
      const unread = window.getByTestId("checks-unread");
      await expect(unread).toHaveCount(0);
      await typeAndCheckSentence(window, language);

      const card = await checkCard(window);
      await expect(unread).toContainText(WORDS[language].count);
      await expect(unread.getByTestId("unread-file")).toHaveCount(0);
      await pointAndClick(window, unread.getByTestId("checks-unread-show"));
      await expectReasonsInside(unread, card, language, app, window);
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a check in a Folder discovers an unreadable file beside a filed Document and drops it when filed out (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window } = await startWithOwnAi(language, BESIDE);
    try {
      const bridge = await coreOf(window);
      const fileDoc = (name: string, folderId: string | null) =>
        bridge.evaluate(
          async (core, args) => {
            const document = (await core.listDocuments()).find((each) => each.name === args.name);
            if (!document) throw new Error(`${args.name} wasn't added.`);
            await core.moveToFolder({ documentIds: [document.id], folderId: args.folderId });
          },
          { name, folderId },
        );
      const harbour = await bridge.evaluate(async (core) => {
        const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
        const [note] = (await core.listMinds()).toSorted((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        );
        if (!note) throw new Error("No Note is open.");
        await core.moveToFolder({ mindIds: [note.id], folderId: folder.id });
        return folder.id;
      });
      await fileDoc("Lamps", harbour);
      await expect
        .poll(() =>
          bridge.evaluate(async (core, folderId) => {
            const { assignments } = await core.getLibrary();
            return assignments.filter((each) => each.groupId === folderId).length;
          }, harbour),
        )
        .toBe(1);

      // Only Lamps is in Harbour: Contract.doc in Old/ is outside this Folder's scope.
      await typeAndCheckSentence(window, language);
      const card1 = await checkCard(window);
      await expect(card1.getByTestId("checks-unread")).toHaveCount(0);
      await window.keyboard.press("Escape");

      // Filing Tides (from Old/) into Harbour brings sibling Contract.doc into scope.
      await fileDoc("Tides", harbour);
      await typeAndCheckSentence(window, language, true);
      const card2 = await checkCard(window);
      const unread = card2.getByTestId("checks-unread");
      await expect(unread).toContainText(
        language === "en" ? "1 file couldn’t be read" : "1 个文件未能读取",
      );
      await pointAndClick(window, unread.getByTestId("checks-unread-show"));
      await expect(unread.getByTestId("unread-file")).toHaveText(
        language === "en" ? /Contract\.doc: Format not read yet/ : /Contract\.doc：暂不支持此格式/,
      );
      await window.keyboard.press("Escape");

      // Moving Tides back out removes Contract.doc from the Folder's scope again.
      await fileDoc("Tides", null);
      await typeAndCheckSentence(window, language, true);
      const card3 = await checkCard(window);
      await expect(card3.getByTestId("checks-unread")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

async function scanScript(folder: string): Promise<string> {
  const script = join(folder, "scans.json");
  await writeFile(
    script,
    JSON.stringify({
      pages: {
        1: { lines: ["Harbour tariff schedule"] },
        2: { fail: "The model failed on this page." },
      },
    }),
  );
  return script;
}

const statusesIn = (window: Page) =>
  window.evaluate(() => (globalThis as unknown as { statuses: DocumentStatus[] }).statuses);

for (const language of ["en", "zh-CN"] as const) {
  test(`a scan with pages that weren’t read offers Read with OCR, which reads them again (${language})`, async () => {
    test.setTimeout(120_000);
    const scripts = await createDataFolder();
    try {
      const picture = readFileSync(join(__dirname, "../tests/fixtures/scans/en-clean.jpg"));
      await writeFiles({
        "Tides.txt": FILES["Tides.txt"] as string,
        "Tariffs.pdf": buildPdf([{ scan: picture }, { scan: picture }]),
      });
      const { app, window } = await launchApp(dataDir, {
        home: library,
        scans: await scanScript(scripts),
      });
      try {
        await setWindowSize(app, window, 1440, 900);
        await dismissChatSetup(window);
        await assertNoBuiltInChatModel(window);
        await setLanguage(window, language);
        await linkAndWait(window);

        await openAll(window);
        const line = window.getByTestId("all-unread");
        await line.getByTestId("all-unread-show").click();
        const row = line.getByTestId("unread-file");
        await expect(row).toHaveAttribute("data-reason", "pages");
        const action = row.getByTestId("unread-file-ocr");
        await expect(action).toHaveText(language === "en" ? "Read with OCR" : "识别文字");

        await window.evaluate(() => {
          const page = globalThis as unknown as { incarnamind: CoreBridge; statuses: string[] };
          page.statuses = [];
          page.incarnamind.on("document.status", (document) => page.statuses.push(document.status));
        });
        await action.click();
        await expect.poll(() => statusesIn(window)).toContain("extracting");
        await expect(row.getByTestId("unread-file-ocr")).toBeVisible({ timeout: 30_000 });
      } finally {
        await app.close();
      }
    } finally {
      await removeDataFolder(scripts);
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a damaged file in All offers Retry in place and clears once fixed (${language})`, async () => {
    test.setTimeout(120_000);
    const damagedPath = join(library, "Damaged.pdf");
    await writeFile(damagedPath, "not a pdf");
    const { app, window } = await launchApp(dataDir, { home: library });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await window.getByTestId("add-documents-input").setInputFiles([damagedPath]);

      await openAll(window);
      const unread = window.getByTestId("all-unread");
      await expect(unread).toContainText(
        language === "en" ? "1 file couldn’t be read" : "1 个文件未能读取",
      );
      await unread.getByTestId("all-unread-show").click();

      const row = unread.getByTestId("unread-file");
      await expect(row).toHaveAttribute("data-reason", "damaged");
      await expect(row).toContainText(
        language === "en"
          ? "The file is damaged or couldn’t be opened."
          : "文件已损坏，或无法打开。",
      );
      const retry = row.getByTestId("unread-file-retry");
      await expect(retry).toHaveText(language === "en" ? "Retry" : "重试");

      await writeFile(damagedPath, buildPdf([{ lines: ["Harbour maintenance schedule."] }]));
      await retry.click();
      await expect
        .poll(
          () =>
            window.evaluate(async () => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (await bridge.listDocuments()).find((each) => each.name === "Damaged")?.status;
            }),
          { timeout: 30_000 },
        )
        .toBe("ready");
      await expect(unread).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await app.close();
    }
  });
}

test("nothing shows in All or Checks when everything in scope was read", async () => {
  test.setTimeout(120_000);
  const { app, window } = await startWithOwnAi("en", {
    "Tides.txt": FILES["Tides.txt"] as string,
  });
  try {
    await typeAndCheckSentence(window, "en");
    await expect((await checkCard(window)).getByTestId("mind-health")).toBeVisible();
    await expect(window.getByTestId("checks-unread")).toHaveCount(0);
    await window.keyboard.press("Escape");

    await openAll(window);
    await expect(window.getByTestId("all-unread")).toHaveCount(0);
  } finally {
    await app.close();
  }
});
