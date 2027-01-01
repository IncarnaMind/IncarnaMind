/**
 * Opens what library.seed.upgrade.ts left with this build: how long the first start with a large
 * Library takes and what its window says meanwhile, the start after that, the old assistant's
 * conversation and Comparison table, and a data folder the app may not write to or has no room in.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { translate } from "../../src/shared/i18n";
import { launchApp, setWindowSize } from "../app";
import { devToolsPort, startLifecycleCopy } from "../lifecycle";
import {
  DATABASE_FILE,
  LARGE,
  manifestPath,
  OLD_WORK,
  profileDirs,
  SNAPSHOTS,
  UPGRADE_ROOT,
  viaCore,
} from "./layout";
import { restore } from "./restore";

const WORK = join(UPGRADE_ROOT, "work");
const REPORT = join(UPGRADE_ROOT, "upgrade-report.json");
const SETTLED = ["ready", "failed", "no-text", "unreadable"];

async function report(scenario: string, facts: unknown): Promise<void> {
  const kept = JSON.parse(await readFile(REPORT, "utf8").catch(() => "{}")) as Record<
    string,
    unknown
  >;
  kept[`${process.platform}:${scenario}`] = facts;
  await writeFile(REPORT, JSON.stringify(kept, null, 1));
}

const reading = (window: Page) =>
  viaCore(
    window,
    async (core, settled) =>
      (await core.listDocuments()).filter(({ status }) => !settled.includes(status)).length,
    SETTLED,
  );

/** When the app's log of this start says each thing, from its first line on. */
function startMarks(log: string) {
  const lines = log.slice(log.lastIndexOf(" app.start ") - 40).split("\n");
  const at = (name: string) => {
    const line = lines.find((each) => each.includes(name));
    return line ? Date.parse(line.slice(0, 24)) : Number.NaN;
  };
  const from = at(" app.start ");
  return {
    windowPaintedMs: at("app.startup.windowPainted") - from,
    coreReadyMs: at("app.startup.coreReady") - from,
    migrated: lines.find((line) => line.includes("storage.migratedOffThread"))?.slice(25) ?? null,
  };
}

test.describe.configure({ mode: "serial" });

test("a large Library: the first start after the update, and the next", async () => {
  test.setTimeout(60 * 60_000);
  await restore(join(SNAPSHOTS, "large"), join(WORK, "large"));
  const dirs = profileDirs(WORK, "large");
  const logFile = join(dirs.data, "logs", "incarnamind.log");
  const still = (window: Page, name: string) =>
    window.screenshot({ path: test.info().outputPath(`large-${name}.png`) });

  const started = Date.now();
  const copy = startLifecycleCopy(dirs.data, dirs.home, ["--remote-debugging-port=0"]);
  const ended = new Promise((resolve) => copy.once("exit", resolve));
  let browser: Browser | null = null;
  const said: { ms: number; words: string }[] = [];
  let usableMs = 0;
  let readyMs = 0;
  let slowestAnswerMs = 0;
  const left: { ms: number; reading: number }[] = [];
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${await devToolsPort(copy)}`);
    const [context] = browser.contexts();
    if (!context) throw new Error("The copy has no window.");
    const window = context.pages()[0] ?? (await context.waitForEvent("page"));
    const home = window.getByTestId("sidebar-home");
    for (let shots = 0; !(await home.isVisible()); shots++) {
      const words = (await window.locator("body").innerText()).replace(/\s+/g, " ").trim();
      if (said.at(-1)?.words !== words) said.push({ ms: Date.now() - started, words });
      if ([0, 4, 20].includes(shots)) await still(window, `starting-${shots}`);
      await window.waitForTimeout(250);
    }
    usableMs = Date.now() - started;
    await still(window, "usable");
    let shot = false;
    await expect
      .poll(
        async () => {
          const asked = Date.now();
          const count = await reading(window);
          slowestAnswerMs = Math.max(slowestAnswerMs, Date.now() - asked);
          left.push({ ms: Date.now() - started, reading: count });
          if (!shot && Date.now() - started > usableMs + 5_000) {
            shot = true;
            await window.getByTestId("sidebar-all").click();
            await still(window, "while-reading");
          }
          return count;
        },
        { timeout: 50 * 60_000, intervals: [1_000] },
      )
      .toBe(0);
    readyMs = Date.now() - started;
    await still(window, "ready");
  } finally {
    await browser?.close().catch(() => undefined);
    copy.kill("SIGTERM");
    await Promise.race([ended, new Promise((late) => setTimeout(late, 30_000))]);
    if (copy.exitCode === null && copy.signalCode === null) copy.kill("SIGKILL");
  }
  const first = startMarks(await readFile(logFile, "utf8"));

  const again = Date.now();
  const { app, window } = await launchApp(dirs.data, { home: dirs.home });
  const nextUsableMs = Date.now() - again;
  const nextReading = await reading(window);
  const held = await viaCore(
    window,
    async (core) => ({
      documents: (await core.listDocuments()).filter(({ status }) => status !== "failed").length,
      notes: (await core.listMinds()).length,
    }),
    null,
  );
  await still(window, "next-start");
  await app.close();
  const next = startMarks(await readFile(logFile, "utf8"));
  await report("large", {
    documents: LARGE.documents,
    usableMs,
    said,
    readyMs,
    readAgain: left[0]?.reading ?? 0,
    slowestAnswerMs,
    first,
    next: { usableMs: nextUsableMs, reading: nextReading, ...next },
    held,
  });
  expect(held).toEqual({ documents: LARGE.documents, notes: LARGE.notes });
  expect(nextReading).toBe(0);
});

for (const language of ["en", "zh-CN"] as const) {
  const { profile, question, note } = OLD_WORK[language];
  test(`the old assistant's work is still there, ${language}`, async () => {
    test.setTimeout(10 * 60_000);
    const before = JSON.parse(await readFile(manifestPath(profile), "utf8")) as {
      cells: string[];
      conversations: { id: string; title: string; messages: number }[];
    };
    test.skip(
      before.conversations.length === 0,
      "The earlier release has no assistant; the pass from v0.1.0-alpha.9 covers its work.",
    );
    await restore(join(SNAPSHOTS, profile), join(WORK, profile));
    const dirs = profileDirs(WORK, profile);
    for (const start of ["first", "second"]) {
      const { app, window } = await launchApp(dirs.data, { home: dirs.home });
      try {
        await setWindowSize(app, window, 1440, 860);
        const search = async (words: string, item: string) => {
          await window.keyboard.press("ControlOrMeta+k");
          await expect(window.getByTestId("palette-search")).toBeFocused();
          await window.keyboard.type(words);
          await window.getByTestId("palette").locator(item).first().click();
        };
        await search(note, '[data-key^="mind:"]');
        const cells = window
          .getByTestId("comparison-table")
          .locator('[data-testid="comparison-cell"][data-status="done"]');
        await expect(cells).toHaveCount(before.cells.length);
        const flat = (texts: string[]) => texts.map((text) => text.replace(/\s+/g, " ").trim());
        expect(flat(await cells.allInnerTexts())).toEqual(flat(before.cells));
        await window.screenshot({
          path: test.info().outputPath(`${profile}-${start}-table.png`),
        });
        await search(question, '[data-key^="said:"], [data-key^="conversation:"]');
        const sheet = window.getByTestId("old-conversation-sheet");
        await expect(sheet).toContainText(question);
        const answer = sheet.locator("[data-answer-id]");
        await expect(answer).toHaveCount(1);
        await expect(answer).toContainText(`This is a scripted Answer to: ${question}`);
        await expect(answer).toContainText('console.log("IncarnaMind");');
        await expect(answer).toContainText("That is all.");
        await window.screenshot({
          path: test.info().outputPath(`${profile}-${start}-conversation.png`),
        });
      } catch (error) {
        await window
          .screenshot({ path: test.info().outputPath(`${profile}-${start}-failed.png`) })
          .catch(() => undefined);
        throw error;
      } finally {
        await app.close();
      }
    }
  });
}

/** Everything under a folder by its content, but the app's own logs and Chromium's files. */
async function contentsOf(data: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const name of await readdir(data)) {
    if (!/^(incarnamind\.db(-wal)?|secrets\.json|Notes|Sources|Documents|meetings)$/.test(name))
      continue;
    const path = join(data, name);
    const files = (await readdir(path, { recursive: true }).catch(() => null))?.map((file) =>
      join(path, file),
    ) ?? [path];
    for (const file of files) {
      const bytes = await readFile(file).catch(() => null);
      if (bytes?.length) out.set(file, createHash("sha256").update(bytes).digest("hex"));
    }
  }
  return out;
}

/** Starts this build where it can't bring the data up to date, and gives what it says. */
async function startRefused(dirs: ReturnType<typeof profileDirs>, language: string, name: string) {
  const shownFile = join(UPGRADE_ROOT, `refusal-${name}.jsonl`);
  await rm(shownFile, { force: true });
  const copy = startLifecycleCopy(
    dirs.data,
    dirs.home,
    ["-r", join(__dirname, "..", "errorBoxes.cjs")],
    { INCARNAMIND_TEST_ERROR_BOXES: shownFile, INCARNAMIND_TEST_ERROR_LANGUAGE: language },
    join(UPGRADE_ROOT, `refusal-${name}.stderr.log`),
  );
  const ended = new Promise<string>((resolve) =>
    copy.once("exit", (code, signal) => resolve(`code=${code} signal=${signal}`)),
  );
  const late = new Promise<string>((resolve) => setTimeout(() => resolve("still open"), 45_000));
  const exited = await Promise.race([ended, late]);
  if (copy.exitCode === null && copy.signalCode === null) copy.kill("SIGKILL");
  await ended;
  const raw = existsSync(shownFile) ? (await readFile(shownFile, "utf8")).trim() : "";
  const shown = raw ? raw.split("\n").map((line) => JSON.parse(line) as { content: string }) : [];
  return { exited, shown };
}

/** The refused start left everything as it was, and with the cause gone the data opens whole. */
async function nothingLost(
  language: "en" | "zh-CN",
  name: string,
  refused: Awaited<ReturnType<typeof startRefused>>,
  before: Map<string, string>,
  said: string,
): Promise<void> {
  const dirs = profileDirs(WORK, OLD_WORK[language].profile);
  const after = await contentsOf(dirs.data);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => after.get(path) !== before.get(path),
  );
  await report(name, { ...refused, changed });
  expect(refused.shown.map(({ content }) => content)).toEqual([said]);
  expect(refused.exited).toBe("code=0 signal=null");
  expect(changed).toEqual([]);
}

async function opensWhole(language: "en" | "zh-CN"): Promise<void> {
  const { profile } = OLD_WORK[language];
  const dirs = profileDirs(WORK, profile);
  const before = JSON.parse(await readFile(manifestPath(profile), "utf8")) as {
    conversations: { id: string }[];
  };
  const { app, window } = await launchApp(dirs.data, { home: dirs.home });
  try {
    expect(
      await viaCore(
        window,
        async (core) => ({
          documents: (await core.listDocuments()).length,
          notes: (await core.listMinds()).length,
          conversations: (await core.listConversations()).map(({ id }) => id),
        }),
        null,
      ),
    ).toEqual({
      documents: 2,
      notes: 1,
      conversations: before.conversations.map(({ id }) => id),
    });
  } finally {
    await app.close();
  }
}

/** Makes a folder and all in it read-only, or writable again. */
async function setWritable(folder: string, writable: boolean): Promise<void> {
  if (writable) await chmod(folder, 0o755);
  for (const entry of await readdir(folder, { withFileTypes: true }))
    if (entry.isDirectory()) await setWritable(join(folder, entry.name), writable);
    else if (entry.isFile()) await chmod(join(folder, entry.name), writable ? 0o644 : 0o444);
  if (!writable) await chmod(folder, 0o555);
}

for (const language of ["en", "zh-CN"] as const)
  test(`a data folder that is read-only during the update, ${language}`, async () => {
    test.setTimeout(10 * 60_000);
    const { profile } = OLD_WORK[language];
    await restore(join(SNAPSHOTS, profile), join(WORK, profile));
    const dirs = profileDirs(WORK, profile);
    const before = await contentsOf(dirs.data);
    await setWritable(dirs.data, false);
    let refused: Awaited<ReturnType<typeof startRefused>>;
    try {
      refused = await startRefused(dirs, language, `read-only-${profile}`);
    } finally {
      await setWritable(dirs.data, true);
    }
    const said = translate(language, "error.startup.readOnly", { folder: dirs.data });
    await nothingLost(language, `read-only-${profile}`, refused, before, said);
    await opensWhole(language);
  });

test("no room left on the disk during the update", async () => {
  test.skip(
    process.platform !== "darwin",
    "A disk of a chosen size is made with hdiutil, on a Mac.",
  );
  test.setTimeout(10 * 60_000);
  const { profile } = OLD_WORK.en;
  const base = join(WORK, profile);
  const image = join(UPGRADE_ROOT, "full.dmg");
  await rm(base, { recursive: true, force: true });
  await mkdir(base, { recursive: true });
  const run = (command: string, args: string[]) => {
    const done = spawnSync(command, args, { encoding: "utf8" });
    if (done.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${done.stderr}`);
    return done.stdout;
  };
  run("hdiutil", ["create", "-size", "200m", "-fs", "HFS+", "-volname", "Full", "-ov", image]);
  run("hdiutil", ["attach", "-nobrowse", "-mountpoint", base, image]);
  try {
    await restore(join(SNAPSHOTS, profile), base);
    const dirs = profileDirs(WORK, profile);
    const before = await contentsOf(dirs.data);
    const free = () => Number(run("df", ["-k", base]).trim().split("\n").at(-1)?.split(/\s+/)[3]);
    await writeFile(join(base, "filler"), Buffer.alloc((free() - 100) * 1024));
    const freeKb = free();
    const refused = await startRefused(dirs, "en", "no-room");
    await rm(join(base, "filler"));
    await nothingLost("en", "no-room", refused, before, translate("en", "error.startup.full"));
    await report("no-room-facts", { freeKb, database: existsSync(join(dirs.data, DATABASE_FILE)) });
    await opensWhole("en");
  } finally {
    spawnSync("hdiutil", ["detach", "-force", base]);
    await rm(image, { force: true }).catch(() => undefined);
  }
});
