import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, openSync, writeSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { isRecord } from "../src/core/errors";
import { heldByAnotherCopy } from "../src/main/instanceLock";
import { coreOf, createDataFolder, dismissChatSetup, removeDataFolder } from "./app";
import {
  copiesWith,
  devToolsPort,
  inCopyWindow,
  killCopies,
  printedDevToolsPort,
  startLifecycleCopy,
  waitForHelpersToEnd,
  windowsOf,
  windowsOfCopy,
} from "./lifecycle";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

let data: string;
let home: string;
let tag: string;
let started: ChildProcess[];
const SLOW_FIXTURE_OBSERVATION_MS = 30_000;
// Not a speed check: a cold Windows runner has taken more than 5 s to paint a copy's first page (#1741).
const FIRST_WINDOW_MS = 30_000;

test.beforeEach(async () => {
  data = await createDataFolder();
  home = await mkdtemp(join(tmpdir(), "incarnamind-startup-"));
  tag = `--startup-progress-${randomUUID()}`;
  started = [];
});
test.afterEach(() => teardownStartup());

async function collectStartupDiagnostics(): Promise<void> {
  const pids = copiesWith(tag, true);
  const path = test.info().outputPath("startup-events.json");
  await writeFile(path, JSON.stringify(await events(), null, 2));
  await test.info().attach("startup-events", { path, contentType: "application/json" });
  const state = test.info().outputPath("startup-state.json");
  await writeFile(
    state,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        ports: await Promise.all(
          started.map(async (copy) => (await printedDevToolsPort(copy)) ?? null),
        ),
        owner: (await ownerState()) ?? null,
        pids,
      },
      null,
      2,
    ),
  );
  await test.info().attach("startup-state", { path: state, contentType: "application/json" });
}

async function teardownStartup(diagnostics = collectStartupDiagnostics): Promise<void> {
  const failures: unknown[] = [];
  try {
    await diagnostics();
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      killCopies(tag);
      await expect.poll(() => copiesWith(tag, true)).toEqual([]);
    } catch (error) {
      failures.push(error);
    }
    let helpersEnded = true;
    try {
      await waitForHelpersToEnd(data);
    } catch (error) {
      failures.push(error);
      helpersEnded = false;
    }
    if (helpersEnded) {
      try {
        await removeDataFolder(data);
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "Startup diagnostics or cleanup failed.");
}

async function events(): Promise<Record<string, unknown>[]> {
  try {
    return (await readFile(join(home, "events.jsonl"), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const value: unknown = JSON.parse(line);
        if (!isRecord(value)) throw new Error("The startup fixture recorded an invalid event.");
        return value;
      });
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return [];
    throw error;
  }
}

function start(
  mode = "ready",
  extraPreloads: string[] = [],
  language = "en",
  choice?: "relaunch" | "report" | "show-folder" | "start-empty" | "restore" | "open-anyway",
  { args = [], copyQuietMs }: { args?: string[]; copyQuietMs?: number } = {},
): ChildProcess {
  const copy = startLifecycleCopy(
    data,
    home,
    [
      tag,
      "--remote-debugging-port=0",
      ...args,
      ...extraPreloads.flatMap((file) => ["-r", join(__dirname, file)]),
      "-r",
      join(__dirname, "startupProgress.cjs"),
    ],
    {
      INCARNAMIND_TEST_STARTUP_DIR: home,
      INCARNAMIND_TEST_STARTUP_MODE: mode,
      INCARNAMIND_TEST_STARTUP_LANGUAGE: language,
      ...(choice && { INCARNAMIND_TEST_STARTUP_CHOICE: choice }),
      ...(copyQuietMs && { INCARNAMIND_TEST_COPY_QUIET_MS: String(copyQuietMs) }),
    },
  );
  started.push(copy);
  return copy;
}

async function done(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  expect(child.exitCode).toBe(0);
}

function visibleCount(recorded: Record<string, unknown>[], pid: number): number {
  const windows = new Map<number, boolean>();
  for (const event of recorded) {
    if (event.pid !== pid || typeof event.windowId !== "number") continue;
    if (event.kind === "window-closed") windows.set(event.windowId, false);
    else if (event.kind === "window-visibility" && typeof event.visible === "boolean")
      windows.set(event.windowId, event.visible);
  }
  return [...windows.values()].filter(Boolean).length;
}

async function ownerState(): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(data, "instance-info.json"), "utf8"));
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function ownerPid(): Promise<number> {
  const owner = await ownerState();
  if (!isRecord(owner) || typeof owner.pid !== "number")
    throw new Error("The startup fixture has no owner process.");
  return owner.pid;
}

async function ownerWindow(owner: ChildProcess): Promise<number> {
  const port = await devToolsPort(owner, FIRST_WINDOW_MS);
  await expect.poll(() => windowsOf(port), { timeout: FIRST_WINDOW_MS }).toBe(1);
  const pid = await ownerPid();
  await expect
    .poll(async () => visibleCount(await events(), pid), { timeout: FIRST_WINDOW_MS })
    .toBe(1);
  expect(
    heldByAnotherCopy(data, (what, error) => {
      throw new Error(what, { cause: error });
    }),
  ).toBe(true);
  await inCopyWindow(port, async (window) => {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    expect(await window.getByTestId("plus-menu").isVisible()).toBe(true);
    const native = (await events()).findLast(
      (event) => event.kind === "window" && event.pid === pid,
    );
    if (!native || !isRecord(native.bounds))
      throw new Error("The startup fixture recorded no native window bounds.");
    const viewport = await window.evaluate(() => ({
      width: globalThis.innerWidth,
      height: globalThis.innerHeight,
    }));
    expect(viewport.width).toBe(native.bounds.width);
    expect(viewport.height).toBeGreaterThan(0);
    expect(viewport.height).toBeLessThanOrEqual(Number(native.bounds.height));
  });
  if (process.env.INCARNAMIND_PACKAGED_APP) {
    const starts = (await events()).filter((event) => event.kind === "start");
    expect(starts.length).toBeGreaterThan(0);
    for (const event of starts) {
      expect(event.packaged).toBe(true);
      expect(String(event.appPath).replaceAll("\\", "/").toLowerCase()).toMatch(
        /\/resources\/app\.asar$/,
      );
    }
  }
  return port;
}

test("failed startup diagnostics still clean the owned process and temporary folders", async () => {
  const owner = start();
  try {
    await ownerWindow(owner);
    expect(copiesWith(tag, true)).toContain(owner.pid);
    await writeFile(join(home, "events.jsonl"), '{"kind":"malformed-diagnostic",\n');
    let originalError: unknown;
    let reportedError: unknown;
    try {
      await teardownStartup(async () => {
        try {
          await collectStartupDiagnostics();
        } catch (error) {
          originalError = error;
          throw error;
        }
      });
    } catch (error) {
      reportedError = error;
    }
    const state = {
      ownerPid: owner.pid,
      pids: copiesWith(tag, true),
      dataExists: existsSync(data),
      homeExists: existsSync(home),
      error:
        reportedError instanceof Error
          ? { name: reportedError.name, message: reportedError.message }
          : null,
      originalErrorPreserved: reportedError === originalError,
    };
    const path = test.info().outputPath("malformed-diagnostic-cleanup.json");
    await writeFile(path, JSON.stringify(state, null, 2));
    await test
      .info()
      .attach("malformed-diagnostic-cleanup", { path, contentType: "application/json" });
    expect(reportedError).toBeInstanceOf(SyntaxError);
    expect(reportedError).toBe(originalError);
    expect(state.pids).toEqual([]);
    expect(state.dataExists).toBe(false);
    expect(state.homeExists).toBe(false);
  } finally {
    await teardownStartup(async () => undefined);
  }
});

test("a lost request-watch event still brings the existing window forward", async () => {
  test.setTimeout(60_000);
  const owner = start("ready", ["instanceWatch.cjs"]);
  await ownerWindow(owner);
  await writeFile(join(home, "hide"), "");
  await expect
    .poll(async () =>
      (await events()).some((event) => event.kind === "hidden" && event.pid === owner.pid),
    )
    .toBe(true);
  const next = start();
  await done(next);
  expect(copiesWith(tag)).toEqual([owner.pid]);
  expect((await events()).filter((event) => event.kind === "problem")).toEqual([]);
  expect(await readFile(join(data, "logs/incarnamind.log"), "utf8")).toContain("app.secondLaunch");
  await ownerWindow(owner);
  const recorded = await events();
  const hiddenAt = recorded.findLastIndex(
    (event) => event.kind === "hidden" && event.pid === owner.pid,
  );
  expect(recorded.slice(hiddenAt + 1)).toContainEqual(
    expect.objectContaining({
      kind: "window-visibility",
      pid: owner.pid,
      visible: true,
    }),
  );
});

test("a slow first startup keeps the next start waiting until the same owner is ready", async () => {
  test.setTimeout(90_000);
  const owner = start("slow");
  await expect.poll(ownerState).toMatchObject({ pid: owner.pid, phase: "starting" });
  const next = start();
  await expect
    .poll(
      async () =>
        (await events()).some((event) => event.pid === owner.pid && event.kind === "delay-elapsed"),
      { timeout: SLOW_FIXTURE_OBSERVATION_MS },
    )
    .toBe(true);
  expect((await events()).filter((event) => event.kind === "problem")).toEqual([]);
  expect(
    (await readdir(join(data, "instance-requests"))).some((name) => name.endsWith(".request.json")),
  ).toBe(true);
  await writeFile(join(home, "continue"), "");
  await done(next);
  await ownerWindow(owner);
  expect(copiesWith(tag)).toEqual([owner.pid]);
});

test("a killed copy leaves a slow fresh launch alone and keeps its saved text", async () => {
  test.setTimeout(90_000);
  const first = start();
  await inCopyWindow(await ownerWindow(first), async (window) => {
    await (await coreOf(window)).evaluate((api) => api.createMind({ title: "Kept after a crash" }));
  });
  const exited = once(first, "exit");
  first.kill("SIGKILL");
  await exited;
  const next = start("slow");
  await expect
    .poll(
      async () =>
        (await events()).some((event) => event.pid === next.pid && event.kind === "delay-elapsed"),
      { timeout: SLOW_FIXTURE_OBSERVATION_MS },
    )
    .toBe(true);
  expect(next.exitCode).toBeNull();
  expect(copiesWith(tag)).toEqual([next.pid]);
  expect((await events()).filter((event) => event.kind === "problem")).toEqual([]);
  await writeFile(join(home, "continue"), "");
  await inCopyWindow(await ownerWindow(next), async (window) => {
    expect(await (await coreOf(window)).evaluate((api) => api.listMinds())).toMatchObject([
      { title: "Kept after a crash" },
    ]);
  });
  expect(await readFile(join(data, "logs/incarnamind.log"), "utf8")).not.toContain(
    "app.startStalled",
  );
});

test("a slow storage start leaves the first window showing its page", async () => {
  test.setTimeout(90_000);
  const owner = start("held-storage");
  await expect
    .poll(async () => (await events()).find((event) => event.kind === "storage-held"), {
      timeout: FIRST_WINDOW_MS,
    })
    .toMatchObject({
      pid: owner.pid,
      visibleWindows: 1,
      pages: [expect.stringMatching(/^file:\/\//)],
    });
  await writeFile(join(home, "release"), "");
  await ownerWindow(owner);
  expect((await events()).filter((event) => event.kind === "problem")).toEqual([]);
});

test("a fresh start applies its migrations on the built app's worker thread", async () => {
  await ownerWindow(start());
  const log = await readFile(join(data, "logs/incarnamind.log"), "utf8");
  expect(log).toMatch(/storage\.migratedOffThread applied=[1-9]/);
  expect(log).not.toContain("storage.migrateOffThreadFailed");
});

for (const language of ["en", "zh-CN"]) {
  test(`a fresh initial launch reaches its native page (${language})`, async () => {
    test.setTimeout(90_000);
    const child = start("quitting", [], language);
    try {
      await ownerWindow(child);
      expect((await events()).filter((event) => event.kind === "problem")).toEqual([]);
    } catch (error) {
      const observation: Record<string, unknown> = {
        failedAt: new Date().toISOString(),
        error: String(error),
      };
      try {
        await expect
          .poll(
            async () =>
              child.exitCode !== null ||
              child.signalCode !== null ||
              (await events()).some(
                (event) => event.kind === "window-main-yield" || event.kind === "problem",
              ),
            { timeout: 60_000 },
          )
          .toBe(true);
        observation.reachedReturn = true;
      } catch (observationError) {
        observation.observationError = String(observationError);
      }
      observation.observedAt = new Date().toISOString();
      observation.owner = await ownerState();
      observation.exitCode = child.exitCode;
      observation.signalCode = child.signalCode;
      const path = test.info().outputPath("initial-page-failure-observation.json");
      await writeFile(path, JSON.stringify(observation, null, 2));
      await test.info().attach("initial-page-failure-observation", {
        path,
        contentType: "application/json",
      });
      throw error;
    }
  });

  test(`a content database that cannot open gives the next step and releases its folder (${language})`, async () => {
    await mkdir(join(data, "incarnamind.db"));
    const child = start("ready", [], language);
    await done(child);
    const recorded = await events();
    const problems = recorded.filter((event) => event.kind === "problem");
    expect(problems).toHaveLength(1);
    const problem = problems[0];
    expect(problem).toMatchObject({
      pid: child.pid,
      title: language === "en" ? "IncarnaMind couldn’t start" : "IncarnaMind 无法启动",
      buttons:
        language === "en"
          ? ["Relaunch", "Quit", "Save a problem report…"]
          : ["重新启动", "退出", "保存问题报告…"],
      visibleWindows: 0,
    });
    const prefix =
      language === "en"
        ? "Your data folder couldn’t be opened.\n\n"
        : "无法打开你的数据文件夹。\n\n";
    if (typeof problem?.content !== "string")
      throw new Error("The startup problem has no native error detail.");
    expect(problem.content.startsWith(prefix)).toBe(true);
    expect(problem.content.slice(prefix.length).trim()).not.toBe("");
    expect(copiesWith(tag, true)).toEqual([]);
    expect(
      heldByAnotherCopy(data, (what, error) => {
        throw new Error(what, { cause: error });
      }),
    ).toBe(false);
  });

  test(`a starting copy without progress gives a starting problem (${language})`, async () => {
    test.setTimeout(90_000);
    const owner = start("slow", [], language);
    await expect.poll(ownerState).toMatchObject({ pid: owner.pid, phase: "starting", progress: 0 });
    const next = start("ready", [], language);
    await done(next);
    const problems = (await events()).filter((event) => event.kind === "problem");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      pid: next.pid,
      visibleWindows: 0,
      content:
        language === "en"
          ? "Another copy hasn’t finished starting. Wait a moment, then open IncarnaMind again."
          : "另一个副本尚未完成启动。请稍候，再重新打开 IncarnaMind。",
    });
    expect(owner.exitCode).toBeNull();
    expect(copiesWith(tag)).toEqual([owner.pid]);
    expect(await windowsOfCopy(owner)).toBe(0);
    expect(await ownerState()).toMatchObject({ pid: owner.pid, phase: "starting", progress: 0 });
    expect(
      heldByAnotherCopy(data, (what, error) => {
        throw new Error(what, { cause: error });
      }),
    ).toBe(true);
  });

  test(`a quitting copy that stops exiting gives a quitting problem (${language})`, async () => {
    test.setTimeout(90_000);
    await ownerWindow(start("quitting", [], language));
    await writeFile(join(home, "quit"), "");
    await expect
      .poll(async () => (await events()).some((event) => event.kind === "quitting-blocked"))
      .toBe(true);
    const next = start("ready", [], language);
    await done(next);
    const problems = (await events()).filter((event) => event.kind === "problem");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      visibleWindows: 0,
      content:
        language === "en"
          ? "Another copy hasn’t finished closing. Wait for it to quit, then open IncarnaMind again."
          : "另一个副本尚未退出。请等待它退出，再重新打开 IncarnaMind。",
    });
    expect(
      heldByAnotherCopy(data, (what, error) => {
        throw new Error(what, { cause: error });
      }),
    ).toBe(true);
  });
}

// protects=choosing Relaunch in the startup error dialog asks Electron to relaunch and releases the folder (#3756); fails_when=Relaunch exits without scheduling a relaunch or leaves the data folder held; no_claim=the OS spawning the second process, which Electron handles after exit.
test("choosing Relaunch on a startup error schedules a relaunch and releases its folder", async () => {
  await mkdir(join(data, "incarnamind.db"));
  const child = start("ready", [], "en", "relaunch");
  await done(child);
  const recorded = await events();
  expect(recorded.filter((event) => event.kind === "relaunch")).toHaveLength(1);
  expect(copiesWith(tag, true)).toEqual([]);
  expect(
    heldByAnotherCopy(data, (what, error) => {
      throw new Error(what, { cause: error });
    }),
  ).toBe(false);
});

// protects=an app that doesn't open still gives the User what we need to find out why, and then its usual choices; fails_when=the report isn't written there, doesn't hold the failed start, or the choice of Relaunch or Quit doesn't come back
test("a startup error offers a problem report, then asks again", async () => {
  await mkdir(join(data, "incarnamind.db"));
  const child = start("ready", [], "en", "report");
  await done(child);
  const recorded = await events();
  expect(recorded.filter((event) => event.kind === "problem")).toHaveLength(2);
  const saved = join(home, "report.txt");
  expect(recorded.filter((event) => event.kind === "shown")).toMatchObject([{ path: saved }]);
  const text = await readFile(saved, "utf8");
  expect(text).toContain("AI programs: none looked for yet");
  expect(text).toMatch(/ERROR app\.startFailed error=/);
  expect(text).not.toContain(home);
});

// protects=a data folder used before whose database is missing or empty never opens as a new Library, and nothing in it is written or removed until the User chooses to start empty; fails_when=a window opens, a database is made, a kept file goes, or Start empty leaves a file behind or loses one; no_claim=the new start after the relaunch, which Electron handles after exit.
for (const [language, loss] of [
  ["en", "missing"],
  ["zh-CN", "empty"],
] as const)
  test(`a data folder whose database is ${loss} isn't opened as a new one (${language})`, async () => {
    const database = join(data, "incarnamind.db");
    const deck = join("Kept decks", "a-document", "original.pptx");
    await mkdir(join(data, "Kept decks", "a-document"), { recursive: true });
    await writeFile(join(data, deck), "the User's own deck");
    if (loss === "empty") await writeFile(database, "");
    const untouched = async () => {
      expect(existsSync(database)).toBe(loss === "empty");
      if (loss === "empty") expect(await readFile(database, "utf8")).toBe("");
      expect(await readFile(join(data, deck), "utf8")).toBe("the User's own deck");
    };

    await done(start("ready", [], language, "show-folder"));
    const recorded = await events();
    const problems = recorded.filter((event) => event.kind === "problem");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      title: language === "en" ? "IncarnaMind couldn’t start" : "IncarnaMind 无法启动",
      content: expect.stringContaining(
        language === "en"
          ? "The file that holds your notes, incarnamind.db, is missing"
          : "存放笔记的文件 incarnamind.db 是空的",
      ),
      buttons:
        language === "en"
          ? ["Show the folder", "Quit", "Save a problem report…", "Start empty"]
          : ["显示文件夹", "退出", "保存问题报告…", "从空白开始"],
      visibleWindows: 0,
    });
    expect(recorded.filter((event) => event.kind === "shown")).toMatchObject([{ path: data }]);
    await untouched();

    await done(start("ready", [], language, "start-empty"));
    expect((await events()).filter((event) => event.kind === "relaunch")).toHaveLength(1);
    const aside = (await readdir(data)).filter((name) => name.startsWith("Old data "));
    expect(aside).toHaveLength(1);
    expect(await readFile(join(data, aside[0] ?? "", deck), "utf8")).toBe("the User's own deck");
    expect(existsSync(database)).toBe(false);
    expect(existsSync(join(data, "Kept decks"))).toBe(false);
  });

// protects=Start empty moves a damaged database aside on every system, where it stays as it was; fails_when=the failed start keeps the file open, as Windows then refuses the move, or the file is changed; no_claim=the new start after the relaunch, which Electron handles after exit.
test("a database whose damage shows only after its migrations can be moved aside", async () => {
  test.setTimeout(90_000);
  const first = start();
  await inCopyWindow(await ownerWindow(first), async (window) => {
    await (await coreOf(window)).evaluate((api) => api.createMind({ title: "Harbour" }));
  });
  const exited = once(first, "exit");
  first.kill("SIGKILL");
  await exited;
  await waitForHelpersToEnd(data);
  const database = join(data, "incarnamind.db");
  damageTable(database, "minds");
  const damaged = await readFile(database);

  await done(start("ready", [], "en", "start-empty"));

  const recorded = await events();
  expect(recorded.filter((event) => event.kind === "problem")).toMatchObject([
    {
      content: expect.stringContaining(
        "The file that holds your notes, incarnamind.db, is damaged",
      ),
    },
  ]);
  expect(await readFile(join(data, "logs/incarnamind.log"), "utf8")).toMatch(
    /core\.startup\.storageReady[\s\S]*core\.startup\.storageReady/,
  );
  expect(recorded.filter((event) => event.kind === "relaunch")).toHaveLength(1);
  expect(existsSync(database)).toBe(false);
  const aside = (await readdir(data)).filter((name) => name.startsWith("Old data "));
  expect(aside).toHaveLength(1);
  expect(damaged.equals(await readFile(join(data, aside[0] ?? "", "incarnamind.db")))).toBe(true);
});

const copiesFolder = () => join(data, "Library copies");
const copiesKept = async () =>
  existsSync(copiesFolder())
    ? (await readdir(copiesFolder())).filter((name) => name.endsWith(".db"))
    : [];
const restoreButton = {
  en: /^Restore the copy of \d+ \w+( \d{4})?, \d+:\d\d( [ap]m)?$/,
  "zh-CN": /^恢复 .*\d+月\d+日 .*\d+:\d\d 的副本$/,
};

/** Leaves a Library with the Note "Harbour" and one copy of it, after the app was killed. */
async function libraryWithCopy(): Promise<string> {
  const writing = start();
  await inCopyWindow(await ownerWindow(writing), async (window) => {
    await (await coreOf(window)).evaluate((api) => api.createMind({ title: "Harbour" }));
  });
  await kill(writing);
  const copy = start("ready", [], "en", undefined, { copyQuietMs: 500 });
  await ownerWindow(copy);
  await expect
    .poll(
      async () => {
        const [name] = await copiesKept();
        return name ? titlesIn(join(copiesFolder(), name)) : [];
      },
      { timeout: 30_000 },
    )
    .toContain("Harbour");
  await kill(copy);
  return (await copiesKept())[0] ?? "";
}

async function kill(copy: ChildProcess): Promise<void> {
  const exited = once(copy, "exit");
  copy.kill("SIGKILL");
  await exited;
  await waitForHelpersToEnd(data);
}

function titlesIn(file: string): unknown[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("SELECT title FROM minds")
      .all()
      .map((row) => row.title);
  } finally {
    db.close();
  }
}

const problemsShown = async () => (await events()).filter((event) => event.kind === "problem");
const oldData = async () => (await readdir(data)).filter((name) => name.startsWith("Old data "));

// protects=a damaged database gives way to the newest copy that opens, and stays as it was beside it; fails_when=a broken copy is offered or put back, the damaged file is lost or changed, or the Notes aren't there at the next start; no_claim=the new start itself, which Electron makes after exit.
for (const language of ["en", "zh-CN"] as const)
  test(`a start that finds the database damaged restores its newest good copy (${language})`, async () => {
    test.setTimeout(150_000);
    const good = await libraryWithCopy();
    await writeFile(
      join(copiesFolder(), "incarnamind-2099-01-01T000000Z.db"),
      "not a database at all ".repeat(500),
    );
    const database = join(data, "incarnamind.db");
    damageTable(database, "minds");
    const damaged = await readFile(database);

    await done(start("ready", [], language, "restore"));

    const [problem] = await problemsShown();
    expect(problem).toMatchObject({
      visibleWindows: 0,
      content: expect.stringContaining(
        language === "en"
          ? "Audio from Meetings made since the copy moves there and stays until you remove it."
          : "副本之后创建的会议，其录音会移到其中并一直保留，直到你将其删除。",
      ),
      buttons: [
        expect.stringMatching(restoreButton[language]),
        ...(language === "en"
          ? ["Quit", "Save a problem report…", "Show the folder", "Start empty"]
          : ["退出", "保存问题报告…", "显示文件夹", "从空白开始"]),
      ],
    });
    expect((await events()).filter((event) => event.kind === "relaunch")).toHaveLength(1);
    const [aside = ""] = await oldData();
    expect(damaged.equals(await readFile(join(data, aside, "incarnamind.db")))).toBe(true);
    expect(await copiesKept()).toContain(good);

    await inCopyWindow(await ownerWindow(start()), async (window) => {
      const minds = await (await coreOf(window)).evaluate((api) => api.listMinds());
      expect(minds.map((mind) => mind.title)).toContain("Harbour");
    });
    expect(await problemsShown()).toHaveLength(1);
  });

// protects=damage in a part of the database nobody reads is told once, with a way back that asks before it does anything, and opening the Library as it is keeps the good copy; fails_when=the notice doesn't come or comes with no copy, the restart isn't asked to restore, or a later copy pushes the good one out; no_claim=the new start itself, which Electron makes after exit.
test("damage found while the app runs offers a restart that restores, or opens as it is", async () => {
  test.setTimeout(240_000);
  const made = await libraryWithCopy();
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const good = `incarnamind-${twoDaysAgo.slice(0, 19).replaceAll(":", "")}Z.db`;
  await rename(join(copiesFolder(), made), join(copiesFolder(), good));
  damageTable(join(data, "incarnamind.db"), "word_export_files");

  // Dismissed, it goes for this run and comes again at the next, for the file is as damaged.
  const dismissed = start("ready", [], "en", "restore", { copyQuietMs: 500 });
  await inCopyWindow(await ownerWindow(dismissed), async (window) => {
    const notice = window.getByTestId("library-damage");
    await notice.getByTestId("library-damage-dismiss").click({ timeout: 30_000 });
    await expect(notice).toHaveCount(0);
  });
  await kill(dismissed);

  const running = start("ready", [], "en", "restore", { copyQuietMs: 500 });
  await inCopyWindow(await ownerWindow(running), async (window) => {
    const notice = window.getByTestId("library-damage");
    await expect(notice).toContainText(
      /The file that holds your notes is damaged\. There is a copy of \d+ \w+/,
      { timeout: 30_000 },
    );
    await window.screenshot({ path: test.info().outputPath("library-damage.png") });
    await notice.getByTestId("library-damage-restart").click();
  });
  await done(running);
  await waitForHelpersToEnd(data);
  const asked = (await events()).filter((event) => event.kind === "relaunch");
  expect(asked).toMatchObject([
    { options: { args: expect.arrayContaining(["--restore-library"]) } },
  ]);
  expect(await problemsShown()).toEqual([]);
  expect(await copiesKept()).toEqual([good]);

  const anyway = start("ready", [], "en", "open-anyway", {
    args: ["--restore-library"],
    copyQuietMs: 500,
  });
  await inCopyWindow(await ownerWindow(anyway), async (window) => {
    const minds = await (await coreOf(window)).evaluate((api) => api.listMinds());
    expect(minds.map((mind) => mind.title)).toContain("Harbour");
  });
  expect(await problemsShown()).toMatchObject([
    {
      title: "Restore your notes from a copy",
      visibleWindows: 0,
      buttons: [
        expect.stringMatching(restoreButton.en),
        "Quit",
        "Save a problem report…",
        "Show the folder",
        "Open anyway",
      ],
    },
  ]);
  await kill(anyway);
  expect(await copiesKept()).toEqual([good]);

  await done(start("ready", [], "en", "restore", { args: ["--restore-library"] }));
  const restarts = (await events()).filter((event) => event.kind === "relaunch");
  expect(restarts).toHaveLength(2);
  expect(restarts.at(-1)).toMatchObject({
    options: { args: expect.not.arrayContaining(["--restore-library"]) },
  });
  expect(await oldData()).toHaveLength(1);
  expect(titlesIn(join(data, "incarnamind.db"))).toContain("Harbour");
});

function damageTable(file: string, table: string): void {
  const db = new DatabaseSync(file);
  const { rootpage } = db
    .prepare("SELECT rootpage FROM sqlite_schema WHERE name = ?")
    .get(table) as { rootpage: number };
  const { page_size: size } = db.prepare("PRAGMA page_size").get() as { page_size: number };
  db.close();
  const handle = openSync(file, "r+");
  writeSync(handle, Buffer.alloc(size), 0, size, (rootpage - 1) * size);
  closeSync(handle);
}
