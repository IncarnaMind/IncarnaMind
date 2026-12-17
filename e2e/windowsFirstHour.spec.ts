import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge, Document } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  linkFolderFromSidebar,
  removeDataFolder,
  setLanguage,
} from "./app";

/*
 * A new person's first hour on Windows with a folder of 60 mixed files: odd names, a long path, a
 * file another program holds open and a read-only one; quitting while it reads, then files moved and
 * renamed while the app is closed. Each step's time, what the Library shows and the log are printed
 * as STEP lines, for the pass's table.
 */

const FIXTURES = join(__dirname, "..", "tests", "fixtures");
const SETTLED: readonly Document["status"][] = ["ready", "failed", "no-text", "waiting-for-model"];

let dataDir: string;
let sources: string;
let holder: ChildProcess | null = null;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  holder?.kill();
  holder = null;
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const step = (name: string, started: number, detail: unknown) =>
  console.log(
    `STEP ${JSON.stringify({ name, ms: Math.round(performance.now() - started), detail })}`,
  );

const sentence = (n: number) =>
  `Field visit ${n}: the tide gauge at berth ${n % 9} read ${(n * 0.37).toFixed(2)} metres, and the crew logged the reading.`;

/** Writes the 60 files; returns the paths of the ones a later step changes. */
async function writeFolder(folder: string) {
  const deep = join(
    folder,
    "Archive 2026",
    "Coastal monitoring programme",
    "Quarterly field reports and station readings",
    "Berth Nine and Berth Ten",
  );
  const chinese = join(folder, "海岸 资料");
  await mkdir(deep, { recursive: true });
  await mkdir(chinese, { recursive: true });
  const formats = join(FIXTURES, "formats");
  const copies: [string, string][] = [
    ["Coastal Flood Risk Review.docx", "Coastal Flood Risk Review.docx"],
    ["Field Report.docx", "Field Report.docx"],
    ["Field Report.docx", "海岸 资料/野外报告 2026.docx"],
    ["Field Station Budget.xlsx", "Field Station Budget.xlsx"],
    ["Regional Revenue.xlsx", "海岸 资料/区域收入.xlsx"],
    ["Quarterly Research Update.pptx", "Quarterly Research Update.pptx"],
    ["Orders.csv", "Orders.csv"],
  ];
  for (const [from, to] of copies) await copyFile(join(formats, from), join(folder, to));
  for (const name of ["dcf.xlsx", "lbo.xlsx", "three-statements.xlsx"]) {
    await copyFile(join(FIXTURES, "workbooks", name), join(folder, `Model ${name}`));
  }
  for (const name of ["article.html", "report.html", "chinese-gbk.html"]) {
    await copyFile(join(FIXTURES, "web", name), join(folder, `Page ${name}`));
  }
  await copyFile(join(FIXTURES, "scans", "en-clean.jpg"), join(folder, "Scanned gauge log.jpg"));
  await copyFile(join(FIXTURES, "scans", "zh-clean.jpg"), join(chinese, "扫描 记录.jpg"));
  for (let n = 1; n <= 10; n++) {
    const pdf = buildPdf([{ lines: [`Report ${n}`, sentence(n), sentence(n + 100)] }]);
    await writeFile(join(n <= 5 ? folder : deep, `Station report ${n}.pdf`), pdf);
  }
  for (let n = 1; n <= 14; n++) {
    await writeFile(join(folder, `Notes ${n}.md`), `# Notes ${n}\n\n${sentence(n + 200)}\n`);
  }
  for (let n = 1; n <= 10; n++) {
    await writeFile(
      join(chinese, `笔记 ${n}.txt`),
      `第${n}次实地考察：${n}号泊位的潮位计读数为${n}.5米。\n`,
    );
  }
  await writeFile(join(folder, "  spaced   name  .md"), `# Spaced\n\n${sentence(400)}\n`);
  await writeFile(join(folder, "Minutes (draft) [v2] #3 & more.txt"), `${sentence(401)}\n`);
  await writeFile(join(deep, "Deep reading with a long path.md"), `# Deep\n\n${sentence(402)}\n`);
  const trailing = join(folder, "Ends with a dot.txt.");
  // Windows drops a name's trailing dot unless the path is given as is.
  await writeFile(
    process.platform === "win32" ? `\\\\?\\${trailing}` : trailing,
    `${sentence(403)}\n`,
  );
  const readOnly = join(folder, "Read only.md");
  await writeFile(readOnly, `# Read only\n\n${sentence(404)}\n`);
  await chmod(readOnly, 0o444);
  const locked = join(folder, "Open in another program.md");
  await writeFile(locked, `# Locked\n\n${sentence(405)}\n`);
  await writeFile(join(folder, "Tide 🌊 notes.md"), `# Tide\n\n${sentence(406)}\n`);
  await writeFile(join(folder, "Berth 9 – summary.md"), `# Summary\n\n${sentence(407)}\n`);
  await writeFile(join(folder, "UPPER CASE.PDF"), buildPdf([{ lines: ["Upper", sentence(408)] }]));
  await writeFile(join(folder, "Empty.md"), "");
  await writeFile(join(folder, "Broken.docx"), "not a Word file at all");
  return { deep, chinese, locked, longest: join(deep, "Deep reading with a long path.md") };
}

/** Holds `path` open with no sharing, as Word or Excel holds a file it has open (Windows only). */
function holdOpen(path: string): ChildProcess | null {
  if (process.platform !== "win32") return null;
  const script = `$f=[System.IO.File]::Open('${path.replace(/'/g, "''")}','Open','ReadWrite','None'); Start-Sleep -Seconds 900`;
  return spawn("powershell.exe", ["-NoProfile", "-Command", script], { stdio: "ignore" });
}

/** Waits until `path` can't be opened, and says how the folder walk's `lstat` sees it. */
async function heldState(path: string) {
  const started = performance.now();
  let openCode = "opened";
  while (performance.now() - started < 20_000) {
    try {
      const handle = await open(path, "r");
      await handle.close();
    } catch (error) {
      openCode = (error as NodeJS.ErrnoException).code ?? String(error);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  let lstatCode = "ok";
  try {
    await lstat(path);
  } catch (error) {
    lstatCode = (error as NodeJS.ErrnoException).code ?? String(error);
  }
  return { ms: Math.round(performance.now() - started), openCode, lstatCode };
}

async function filesOnDisk(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await filesOnDisk(path)));
    else found.push(path);
  }
  return found;
}

const documentsOf = (window: Page) =>
  window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await core.listDocuments()).map((each) => ({
      name: each.name,
      kind: each.kind,
      status: each.status,
      file: each.fileStatus,
      failure: each.failure,
      path: each.path,
    }));
  });

async function settle(window: Page, atLeast: number, timeout: number) {
  let last: Awaited<ReturnType<typeof documentsOf>> = [];
  await expect
    .poll(
      async () => {
        last = await documentsOf(window);
        return last.length >= atLeast && last.every((each) => SETTLED.includes(each.status));
      },
      { timeout, intervals: [1_000] },
    )
    .toBe(true);
  return last;
}

function listen(window: Page, app: ElectronApplication, into: string[]) {
  window.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      into.push(`${message.type()}: ${message.text().slice(0, 400)}`);
    }
  });
  window.on("pageerror", (error) => into.push(`pageerror: ${error.message.slice(0, 400)}`));
  app.process().stderr?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n"))
      if (line.trim()) into.push(`main: ${line.slice(0, 400)}`);
  });
}

const logTail = (dir: string) => {
  try {
    return readFileSync(join(dir, "logs", "incarnamind.log"), "utf8")
      .split("\n")
      .filter((line) => /warn|error/i.test(line))
      .slice(-60);
  } catch {
    return ["(no log file)"];
  }
};

for (const language of ["en", "zh-CN"] as const) {
  test(`a first hour with a folder of 60 mixed files (${language})`, async () => {
    test.setTimeout(900_000);
    const folder = join(sources, language === "en" ? "Field work" : "野外 工作");
    const { deep, chinese, locked, longest } = await writeFolder(folder);
    console.log(`STEP ${JSON.stringify({ name: "longest path", detail: longest.length })}`);
    holder = holdOpen(locked);
    if (holder) step("held open", performance.now(), await heldState(locked));
    const onDisk = await filesOnDisk(folder);
    console.log(`STEP ${JSON.stringify({ name: "files on disk", detail: onDisk.length })}`);
    const messages: string[] = [];

    let started = performance.now();
    let { app, window } = await launchApp(dataDir);
    listen(window, app, messages);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    step("open", started, null);

    started = performance.now();
    await linkFolderFromSidebar(app, window, folder);
    step("link", started, null);
    await expect
      .poll(
        async () => (await documentsOf(window)).filter((each) => each.status === "ready").length,
        {
          timeout: 300_000,
        },
      )
      .toBeGreaterThanOrEqual(6);
    const before = await documentsOf(window);
    step("quit while reading", started, {
      documents: before.length,
      ready: before.filter((each) => each.status === "ready").length,
    });
    await app.close();

    started = performance.now();
    ({ app, window } = await launchApp(dataDir));
    listen(window, app, messages);
    const read = await settle(window, 50, 600_000);
    step("read after restart", started, {
      count: read.length,
      byStatus: Object.fromEntries(
        SETTLED.map((status) => [status, read.filter((each) => each.status === status).length]),
      ),
      notReady: read.filter((each) => each.status !== "ready"),
      noDocument: onDisk
        .map((path) => basename(path))
        .filter((name) => !read.some((each) => each.path && basename(each.path) === name)),
    });
    await window.screenshot({ path: test.info().outputPath(`library-${language}.png`) });

    started = performance.now();
    const found = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const terms = ["tide gauge", "潮位计", "berth fees", "Spaced"];
      const hits: Record<string, number> = {};
      for (const term of terms)
        hits[term] = (await core.searchPassages(term, { mode: "keyword" })).length;
      return hits;
    });
    step("search", started, found);
    holder?.kill();
    holder = null;
    const lockedLater = join(folder, "Notes 3.md");
    holder = holdOpen(lockedLater);
    if (holder) {
      started = performance.now();
      const held = await heldState(lockedLater);
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      const whileRunning = (await documentsOf(window)).filter((each) => each.name === "Notes 3");
      const lockedFirst = (await documentsOf(window)).filter((each) =>
        each.name.startsWith("Open in another program"),
      );
      await app.close();
      ({ app, window } = await launchApp(dataDir));
      listen(window, app, messages);
      await settle(window, 50, 300_000);
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      const afterRestart = (await documentsOf(window)).filter((each) => each.name === "Notes 3");
      step("read file held open by another program", started, {
        held,
        whileRunning,
        afterRestart,
        lockedFirstAfterRelease: lockedFirst,
      });
    }
    await app.close();
    holder?.kill();
    holder = null;

    await rename(join(folder, "Field Report.docx"), join(folder, "Field Report (final).docx"));
    await rename(join(folder, "Notes 1.md"), join(deep, "Notes 1.md"));
    await rename(join(chinese, "笔记 1.txt"), join(chinese, "笔记 第一.txt"));
    await rename(join(folder, "Station report 1.pdf"), join(chinese, "站点 报告 1.pdf"));
    await writeFile(
      join(folder, "Notes 2.md"),
      `${await readFile(join(folder, "Notes 2.md"), "utf8")}\nEdited while closed.\n`,
    );

    started = performance.now();
    ({ app, window } = await launchApp(dataDir));
    listen(window, app, messages);
    const after = await settle(window, 50, 300_000);
    const names = after.map((each) => each.name);
    step("moved and renamed while closed", started, {
      count: after.length,
      renamed: names.filter((name) => /Field Report|笔记 第一|站点|Notes 1$/.test(name)),
      missing: after.filter((each) => each.file !== "available"),
      duplicates: names.filter((name, index) => names.indexOf(name) !== index),
    });
    await app.close();
    console.log(`STEP ${JSON.stringify({ name: "console", detail: messages.slice(0, 80) })}`);
    console.log(`STEP ${JSON.stringify({ name: "log", detail: logTail(dataDir) })}`);
  });
}

test("a file another program holds open past the wait, then lets go", async () => {
  test.skip(process.platform !== "win32", "Holding a file open with no sharing is Windows only.");
  test.setTimeout(900_000);
  const folder = join(sources, "Held");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "Free.md"), `# Free\n\n${sentence(500)}\n`);
  const held = join(folder, "Held by Word.md");
  await writeFile(held, `# Held\n\n${sentence(501)}\n`);
  holder = holdOpen(held);
  step("held open", performance.now(), await heldState(held));

  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  let started = performance.now();
  await linkFolderFromSidebar(app, window, folder);
  const heldDocument = async () =>
    (await documentsOf(window)).find((each) => each.name === "Held by Word") ?? null;
  await expect.poll(heldDocument, { timeout: 400_000, intervals: [5_000] }).not.toBeNull();
  step("held file shown", started, await heldDocument());
  await expect
    .poll(async () => (await heldDocument())?.status, { timeout: 120_000 })
    .not.toMatch(/queued|extracting|embedding/);
  step("held file settled", started, await heldDocument());
  await window.screenshot({ path: test.info().outputPath("held-open.png") });

  holder?.kill();
  holder = null;
  started = performance.now();
  let last = await heldDocument();
  try {
    await expect
      .poll(
        async () => {
          last = await heldDocument();
          return last?.status;
        },
        { timeout: 120_000, intervals: [2_000] },
      )
      .toBe("ready");
  } finally {
    step("after the other program lets go", started, last);
    console.log(`STEP ${JSON.stringify({ name: "log", detail: logTail(dataDir) })}`);
  }
  await app.close();
});
