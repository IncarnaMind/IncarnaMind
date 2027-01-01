import { execFileSync } from "node:child_process";
import { mkdir, readdir, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openAll, openFolderInAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  linkFolderFromSidebar,
  openLinkedFolderMenu,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";
import { holdOwnerFile, type OwnerFileHolder } from "./ownerFileHolder";

/**
 * Files another program holds so that nobody else reads them, held by a real process of its own.
 * What the core does with one is in `tests/core/heldFiles.test.ts`, which runs everywhere.
 */
test.skip(process.platform !== "win32", "Only Windows lets a program keep others from reading.");

const WORDS = {
  en: {
    report: "Harbour report",
    facts: "Harbour facts",
    wrong: "The ferry carried 412,000 passengers in 2025.",
    right: "The ferry carried 214,000 passengers in 2025.",
    source: "The harbour office counted: the ferry carried 214,000 passengers in 2025.",
    sourceNow: "The harbour office counted again: the ferry carried 214,000 passengers in 2025.",
  },
  "zh-CN": {
    report: "港口报告",
    facts: "港口资料",
    wrong: "2025年轮渡运送旅客412000人次。",
    right: "2025年轮渡运送旅客214000人次。",
    source: "港务局统计，2025年轮渡运送旅客214000人次。",
    sourceNow: "港务局重新统计，2025年轮渡运送旅客214000人次。",
  },
} as const;
type Language = keyof typeof WORDS;

const word = (...texts: string[]) => wordFile({ body: texts.map((t) => paragraph(t)).join("") });

let root: string;
let holder: OwnerFileHolder | undefined;
test.beforeEach(async () => {
  root = await createDataFolder();
});
test.afterEach(async () => {
  await holder?.release();
  holder = undefined;
  await removeDataFolder(root);
});

const letGo = async () => {
  await holder?.release();
  holder = undefined;
};
const holdUnread = async (file: string, saving?: string) => {
  holder = await holdOwnerFile(file, join(root, "holder.jsonl"), {
    share: "None",
    access: "ReadWrite",
    ...(saving && { saving }),
  });
};

/** The app with the report and its source added, both read, and its folders. */
async function launched(language: Language) {
  const words = WORDS[language];
  const [files, output, data, scenario, bin] = await Promise.all(
    ["files", "output", "data", "scenario", "bin"].map(async (name) => {
      const folder = join(root, name);
      await mkdir(folder);
      return folder;
    }),
  );
  if (!files || !output || !data || !scenario || !bin) throw new Error("No folders.");
  const report = join(files, `${words.report}.docx`);
  const facts = join(files, `${words.facts}.md`);
  await writeFile(report, word(words.wrong));
  await writeFile(facts, `${words.source}\n`);
  await writeOwnAiCheckConfig(scenario, {
    truth: [
      { match: "412", verdict: "contradicted", sourceQuote: "214" },
      { match: "214", verdict: "supported", sourceQuote: "214" },
    ],
  });
  const { app, window } = await launchApp(data, {
    examples: false,
    ownAi: await installOwnAiDriverShim(bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await setLanguage(window, language);
  await connectOwnAiStandIn(window);
  await window.evaluate(async (path) => {
    await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setOutputLocation(
      path,
    );
  }, output);
  await window.getByTestId("add-documents-input").setInputFiles([facts, report]);
  return { app, window, words, files, output, report, facts };
}

const checkButton = (window: Page) => window.getByTestId("file-check").getByTestId("note-check");
const card = (window: Page) => window.getByTestId("file-check-card");
const showCard = async (window: Page) => {
  if (!(await card(window).isVisible())) await pointAndClick(window, checkButton(window));
  await expect(card(window)).toBeVisible();
};
const checkAgain = async (window: Page) => {
  await showCard(window);
  await pointAndClick(window, window.getByTestId("file-check-again"));
};

// protects=a checked file another app holds: its export says the app is using it and Try again works once it is let go, and a check after it was saved again says so with Try again, never judging the old text; fails_when=the line says the file is missing or offers another folder, or the old sentence is checked again; no_claim=whether Word itself lets others read an open file.
test("a report another app holds: its export and its next check say so, and work once it is let go", async () => {
  test.setTimeout(240_000);
  const { app, window, words, output, report } = await launched("en");
  try {
    await pointAndClick(window, window.getByTestId("check-added-document"));
    await expect(checkButton(window)).toHaveAttribute("data-state", "look", { timeout: 60_000 });

    await holdUnread(report);
    await showCard(window);
    await pointAndClick(window, window.getByTestId("file-check-more"));
    await pointAndClick(window, window.getByTestId("file-check-export-word"));
    const line = window.getByTestId("export-result");
    await expect(line).toContainText(
      translate("en", "error.document.fileHeld", { name: words.report }),
    );
    expect(await readdir(output)).toEqual([]);
    await letGo();
    await pointAndClick(window, line.getByTestId("export-try-again"));
    await expect.poll(() => readdir(output)).toHaveLength(1);

    const next = join(root, "next.docx");
    await writeFile(next, word(words.right));
    await holdUnread(report, next);
    await checkAgain(window);
    const problem = card(window).getByTestId("file-check-problem");
    await expect(problem).toContainText(
      translate("en", "error.check.savedAgain.held", { name: words.report }),
      { timeout: 30_000 },
    );
    await letGo();
    await pointAndClick(window, problem.getByTestId("file-check-try-again"));
    await expect(checkButton(window)).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
  } finally {
    await app.close();
  }
});

// protects=a source saved again and held is named by the check as not read, and by nothing once it is let go and read by itself; fails_when=the card says all is supported on the source's old text, or the file stays blocked; no_claim=how long OneDrive or a virus scanner holds one.
test("a source another app saved and holds: the check names it, and it is read by itself once let go", async () => {
  test.setTimeout(240_000);
  const { app, window, words, facts, report } = await launched("zh-CN");
  const language = "zh-CN";
  try {
    await writeFile(report, word(words.right));
    await pointAndClick(window, window.getByTestId("check-added-document"));
    await expect(checkButton(window)).toHaveAttribute("data-state", "checked", { timeout: 60_000 });

    const next = join(root, "next.md");
    await writeFile(next, `${words.sourceNow}\n`);
    await holdUnread(facts, next);
    await checkAgain(window);
    const unread = card(window).getByTestId("file-unread");
    await expect(unread).toBeVisible({ timeout: 60_000 });
    await unread.getByTestId("file-unread-show").click();
    await expect(unread).toContainText(words.facts);
    await expect(unread).toContainText(translate(language, "unread.reason.changedHeld"));
    await expect(checkButton(window)).not.toHaveAttribute("data-state", "checked");
    await openAll(window);
    const mark = window.getByText(translate(language, "documents.fileShort.held"), { exact: true });
    await expect(mark).toBeVisible();
    await expect(window.getByTestId("all-unread")).toBeVisible();

    await letGo();
    await expect(mark).toHaveCount(0);
    await expect(window.getByTestId("all-unread")).toHaveCount(0);
    await expect
      .poll(() =>
        window.evaluate(async (query) => {
          const { incarnamind } = globalThis as unknown as { incarnamind: CoreBridge };
          return (await incarnamind.searchDocumentText(query)).length;
        }, "重新统计"),
      )
      .toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});

// protects=a linked folder's online-only file is counted and left on the server until the User asks for it; fails_when=it is read, and so downloaded, unasked, or asked for and not read; no_claim=the attributes a real OneDrive file has, which only OneDrive can show.
test("an online-only file of a linked folder is left alone", async () => {
  test.setTimeout(120_000);
  const { app, window, files } = await launched("en");
  try {
    const folder = join(files, "OneDrive - Harbour");
    await mkdir(folder);
    await writeFile(join(folder, "Local.md"), "The quay is 3 km long.\n");
    const away = join(folder, "Away.docx");
    await writeFile(away, "");
    execFileSync("fsutil", ["sparse", "setflag", away]);
    await truncate(away, 0);
    execFileSync("fsutil", ["file", "seteof", away, "400000"]);
    const fees = join(folder, "Quay fees.md");
    await writeFile(fees, "Mooring at the quay costs £40 a night.\n");
    execFileSync("attrib", ["+O", away]);
    execFileSync("attrib", ["+O", fees]);

    await linkFolderFromSidebar(app, window, folder);
    await expect
      .poll(() =>
        window.evaluate(async () => {
          const { incarnamind } = globalThis as unknown as { incarnamind: CoreBridge };
          return (await incarnamind.listLinkedFolders()).map(({ onlineOnly }) => onlineOnly.files);
        }),
      )
      .toEqual([2]);
    const names = () =>
      window.evaluate(async () => {
        const { incarnamind } = globalThis as unknown as { incarnamind: CoreBridge };
        return (await incarnamind.listDocuments()).map(({ name }) => name);
      });
    expect(await names()).toContain("Local");
    expect(await names()).not.toContain("Away");
    expect(await names()).not.toContain("Quay fees");

    // Asked for, they are read.
    const row = await openFolderInAll(window, "OneDrive - Harbour");
    const menu = await openLinkedFolderMenu(row);
    await pointAndClick(window, menu.getByTestId("linkedFolder.download"));
    await expect.poll(names, { timeout: 30_000 }).toContain("Quay fees");
    await expect
      .poll(
        () =>
          window.evaluate(async () => {
            const { incarnamind } = globalThis as unknown as { incarnamind: CoreBridge };
            return (await incarnamind.searchDocumentText("Mooring")).length;
          }),
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});
