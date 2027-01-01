/**
 * Sleep, wake, midnight across year end, and clock-back behaviour in the built Electron window:
 * 1. Across a 10-minute sleep (powerMonitor suspend/resume + shifted main & renderer clocks),
 *    a live Note conversation finishes without duplicating requests, a queued follow-up lands,
 *    an unsent draft in the input stays intact, a Linked folder file added during sleep is
 *    picked up on wake, an ask card waiting across sleep can be answered on wake, and an AI
 *    program that exits during sleep settles cleanly (never stuck working).
 * 2. Crossing midnight across year end (2026-12-31 23:55 -> 2027-01-01 09:00) and setting the
 *    clock back by a day update Home, Recently deleted, and Note conversation timestamps on
 *    wake without restarting, in English and Simplified Chinese.
 */
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { expectDocumentStatus, openAll, openRecentlyDeleted } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  linkFolderFromSidebar,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  toggleConversationFromPageMenu,
} from "./app";
import { installProgram, programAt } from "./program";

const MINUTE = 60_000;

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));
const requestsBegun = () =>
  readFile(join(bin, "mode.requests"), "utf8").then(
    (text) => text.split("\n").filter(Boolean).length,
    () => 0,
  );

/** Installs a reversible Date + performance.now offset hook in main and renderer. */
async function installClockHook(app: ElectronApplication, window: Page): Promise<void> {
  const hook = () => {
    const g = globalThis as unknown as {
      __sleepClockInstalled?: boolean;
      __sleepDateOffset: number;
      __sleepPerfOffset: number;
      __sleepRealNow: () => number;
    };
    if (g.__sleepClockInstalled) return;
    g.__sleepClockInstalled = true;
    g.__sleepDateOffset = 0;
    g.__sleepPerfOffset = 0;
    const RealDate = globalThis.Date;
    const realNow = RealDate.now.bind(RealDate);
    g.__sleepRealNow = realNow;
    const ProxiedDate = new Proxy(RealDate, {
      construct(target, args) {
        if (args.length === 0) {
          return Reflect.construct(target, [realNow() + g.__sleepDateOffset], target);
        }
        return Reflect.construct(target, args, target);
      },
      apply() {
        return new RealDate(realNow() + g.__sleepDateOffset).toString();
      },
      get(target, prop, receiver) {
        if (prop === "now") return () => realNow() + g.__sleepDateOffset;
        const val = Reflect.get(target, prop, receiver);
        return typeof val === "function" ? val.bind(target) : val;
      },
    });
    globalThis.Date = ProxiedDate;
    const realPerf = performance.now.bind(performance);
    performance.now = () => realPerf() + g.__sleepPerfOffset;
  };
  await app.evaluate(hook);
  await window.evaluate(hook);
}

/** Shifts Date (and optionally performance.now) by `deltaMs` in both main and renderer. */
async function shiftClocks(
  app: ElectronApplication,
  window: Page,
  deltaMs: number,
  includePerf: boolean,
): Promise<void> {
  await app.evaluate(
    (_, arg) => {
      const g = globalThis as unknown as { __sleepDateOffset: number; __sleepPerfOffset: number };
      g.__sleepDateOffset += arg.delta;
      if (arg.perf) g.__sleepPerfOffset += arg.delta;
    },
    { delta: deltaMs, perf: includePerf },
  );
  await window.evaluate(
    (arg) => {
      const g = globalThis as unknown as { __sleepDateOffset: number; __sleepPerfOffset: number };
      g.__sleepDateOffset += arg.delta;
      if (arg.perf) g.__sleepPerfOffset += arg.delta;
    },
    { delta: deltaMs, perf: includePerf },
  );
}

/** Pins Date to a specific wall-clock epoch ms in both main and renderer (leaves performance.now monotonic). */
async function setWallClock(
  app: ElectronApplication,
  window: Page,
  epochMs: number,
): Promise<void> {
  await app.evaluate((_, targetMs) => {
    const g = globalThis as unknown as {
      __sleepDateOffset: number;
      __sleepRealNow: () => number;
    };
    g.__sleepDateOffset = targetMs - g.__sleepRealNow();
  }, epochMs);
  await window.evaluate((targetMs) => {
    const g = globalThis as unknown as {
      __sleepDateOffset: number;
      __sleepRealNow: () => number;
    };
    g.__sleepDateOffset = targetMs - g.__sleepRealNow();
  }, epochMs);
}

/** Imitates OS sleep/wake: powerMonitor suspend, clock jump, optional while-asleep hook, then resume. */
async function sleepAndWake(
  app: ElectronApplication,
  window: Page,
  sleepMs: number,
  whileAsleep?: () => Promise<void>,
): Promise<void> {
  await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("suspend"));
  await shiftClocks(app, window, sleepMs, true);
  if (whileAsleep) await whileAsleep();
  await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));
}

const outcomesOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const turns = await bridge.noteTurnsForMind(id);
    return turns.map((each) => each.outcome);
  }, mindId);

/** Connects the Claude Code stand-in to `folderIds` via the public bridge. */
async function connectStandIn(window: Page, folderIds: string[]): Promise<void> {
  await window.evaluate(async (ids) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: ids,
      propose: true,
    });
  }, folderIds);
}

// protects=across a 10-minute sleep, an in-flight Note conversation, queued follow-up, unsent draft, ask card, exited AI program, and Linked folder file added during sleep all settle without restarting; fails_when=turns stall, duplicate requests send, draft is lost, or Linked folder edits wait until restart
test("across sleep and wake, a writing Note conversation, queued follow-up, unsent draft, ask card, exited AI program, and Linked folder file added during sleep all settle without restarting", async () => {
  test.setTimeout(150_000);
  const library = join(sources, "Harbour Files");
  await mkdir(library, { recursive: true });
  await writeFile(
    join(library, "Harbour Plan.md"),
    "# Harbour Plan\n\nA second ramp at Kestrel Bay is planned for 2027.\n",
  );

  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  await acceptPlainTextKeys(window);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await installClockHook(app, window);

    await linkFolderFromSidebar(app, window, library);
    await expectDocumentStatus(window, "Harbour Plan", "ready", { timeout: 30_000 });
    const folderId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const lib = await bridge.getLibrary();
      return lib.groups.find((g) => g.name === "Harbour Files")?.id ?? "";
    });
    expect(folderId).not.toBe("");
    await connectStandIn(window, [folderId]);

    await newMind(window);
    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    expect(mindId).not.toBe("");
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");

    // 1. Start a live turn, queue a second message, and leave an unsent draft in the input.
    await stepTo(0);
    await nextRun("queue-turn");
    await pointAndClick(window, input);
    await window.keyboard.type("Summarise the harbour plan");
    await window.keyboard.press("Enter");
    await expect(group.getByTestId("note-ask-pill-text")).toHaveText("Writing reply", {
      timeout: 20_000,
    });
    await window.keyboard.type("Also list the dates");
    await window.keyboard.press("Enter");
    await expect(panel.getByTestId("note-column-held")).toBeVisible();
    const unsentDraft = "Unsent draft kept across sleep";
    await window.keyboard.type(unsentDraft);
    await expect(input).toHaveValue(unsentDraft);

    // Sleep 10 minutes while adding a new file into the Linked folder on disk.
    await sleepAndWake(app, window, 10 * MINUTE, async () => {
      await writeFile(
        join(library, "Harbour Addendum.md"),
        "# Harbour Addendum\n\nSpring tides add 40 cm to the quay depth.\n",
      );
    });

    // Draft survives wake; releasing the stepped run lands both turns with exactly 2 requests.
    await expect(input).toHaveValue(unsentDraft);
    await stepTo(1);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "working"]);
    await stepTo(2);
    await stepTo(3);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "landed"]);
    expect(await requestsBegun()).toBe(2);

    // 2. Ask card waiting across 10-minute sleep can be answered on wake.
    await input.fill("");
    await nextRun("ask-command");
    await pointAndClick(window, input);
    await window.keyboard.type("Check the script");
    await window.keyboard.press("Enter");
    const askCard = group.getByTestId("own-ask-card");
    await expect(askCard).toBeVisible({ timeout: 20_000 });
    await sleepAndWake(app, window, 10 * MINUTE);
    await expect(askCard).toBeVisible();
    await pointAndClick(
      window,
      askCard.getByTestId("own-ask-answers").getByRole("button", { name: "Allow once" }),
    );
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "landed", "landed"]);

    // 3. AI program exited while asleep settles cleanly in zh-CN too (never stuck working).
    await setLanguage(window, "zh-CN");
    await nextRun("ask-child");
    await pointAndClick(window, input);
    await window.keyboard.type("在睡眠中退出测试");
    await window.keyboard.press("Enter");
    await expect(askCard).toBeVisible({ timeout: 20_000 });
    const childFile = join(bin, "mode.child");
    await expect
      .poll(async () => (await readFile(childFile, "utf8").catch(() => "")).trim(), {
        timeout: 15_000,
      })
      .not.toBe("");
    const pids = (await readFile(childFile, "utf8"))
      .trim()
      .split(/\s+/)
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n) && n > 0);
    await sleepAndWake(app, window, 10 * MINUTE, async () => {
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }
    });
    await expect
      .poll(
        async () => {
          const outcomes = await outcomesOf(window, mindId);
          return outcomes[3];
        },
        { timeout: 30_000 },
      )
      .not.toBe("working");
    await expect
      .poll(() =>
        window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await bridge.noteRunningTurns()).length;
        }),
      )
      .toBe(0);
    await expect(askCard).toHaveCount(0);

    // 4. Linked folder file written during sleep was picked up without restarting.
    await setLanguage(window, "en");
    await openAll(window);
    await expectDocumentStatus(window, "Harbour Addendum", "ready", { timeout: 30_000 });
  } finally {
    await app.close();
  }
});

// protects=crossing midnight into a new year and setting the clock back by a day update Home, Recently deleted, and Note conversation timestamps on wake without restarting; fails_when=dates stay frozen on the previous day or daysLeft exceeds 30
test("crossing midnight into a new year and setting the clock back by a day update Home, Recently deleted, and Note conversation times on wake without restarting (en and zh-CN)", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  await acceptPlainTextKeys(window);
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await installClockHook(app, window);

    // Pin local wall clock to 2026-12-31 23:55:00 and wake so Home renders that date.
    const dec31Late = new Date(2026, 11, 31, 23, 55, 0).getTime();
    const jan01Morning = new Date(2027, 0, 1, 9, 0, 0).getTime();
    const dec30Late = new Date(2026, 11, 30, 23, 55, 0).getTime();

    await setWallClock(app, window, dec31Late);
    await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));

    // Create a named Note, open its conversation column, and send a turn at 2026-12-31 23:55.
    const folderId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Year End", description: "" });
      return folder.id;
    });
    await connectStandIn(window, [folderId]);
    await newMind(window);
    await nameMind(window, "Year-end Note");
    const noteId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    expect(noteId).not.toBe("");
    await toggleConversationFromPageMenu(window);
    const column = window.getByTestId("note-column");
    await expect(column).toBeVisible();
    await nextRun("plan");
    const input = column.getByTestId("note-ask-input");
    await pointAndClick(window, input);
    await window.keyboard.type("Year-end check");
    await window.keyboard.press("Enter");
    await expect.poll(() => outcomesOf(window, noteId), { timeout: 30_000 }).toEqual(["landed"]);

    // Create and delete a second Note at 2026-12-31 23:55 so Recently deleted shows Today + 30 days.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const doomed = await bridge.createMind({ title: "Old Draft" });
      await bridge.deleteMind(doomed.id);
    });

    const deletedSection = await openRecentlyDeleted(window);
    const deletedRow = deletedSection.getByTestId("deleted-item").filter({
      has: window.getByTestId("deleted-name").filter({ hasText: /^Old Draft$/ }),
    });
    await expect(deletedRow.getByTestId("deleted-when")).toContainText("Today");
    await expect(deletedRow.getByTestId("deleted-left")).toHaveText("30 days");

    // Cross midnight into 2027-01-01 09:00 via wake (NO restart!).
    await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("suspend"));
    await setWallClock(app, window, jan01Morning);
    await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));

    // Recently deleted updates immediately on wake to Yesterday + 30 days (9h elapsed).
    await expect(deletedRow.getByTestId("deleted-when")).toHaveText("Yesterday");
    await expect(deletedRow.getByTestId("deleted-left")).toHaveText("30 days");

    // Home updates immediately to Friday 1 January + Good morning.
    await pointAndClick(window, window.getByTestId("sidebar-home"));
    await expect(window.getByTestId("home-greeting")).toHaveText("Good morning");
    await expect(window.getByTestId("home-line")).toHaveText("Friday 1 January");

    // Note conversation sent time updates to include "31 Dec 2026".
    const noteTab = window
      .locator('[data-testid="tab"]')
      .filter({ hasText: "Year-end Note" })
      .first();
    await pointAndClick(window, noteTab);
    await expect(column.locator(".note-column-sent-time").first()).toContainText("31 Dec 2026");

    // Set clock BACK by 1 day to 2026-12-30 23:55 and wake: daysLeft stays clamped at 30 (never 31!).
    await setWallClock(app, window, dec30Late);
    await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));
    const deletedAfterBack = await openRecentlyDeleted(window);
    const rowAfterBack = deletedAfterBack.getByTestId("deleted-item").filter({
      has: window.getByTestId("deleted-name").filter({ hasText: /^Old Draft$/ }),
    });
    await expect(rowAfterBack.getByTestId("deleted-left")).toHaveText("30 days");

    // Verify Simplified Chinese on the same session without restarting!
    await setLanguage(window, "zh-CN");
    await expect(rowAfterBack.getByTestId("deleted-left")).toHaveText("30 天");

    await setWallClock(app, window, jan01Morning);
    await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));
    await expect(rowAfterBack.getByTestId("deleted-when")).toHaveText("昨天");
    await expect(rowAfterBack.getByTestId("deleted-left")).toHaveText("30 天");

    await pointAndClick(window, window.getByTestId("sidebar-home"));
    await expect(window.getByTestId("home-greeting")).toHaveText("早上好");
    await expect(window.getByTestId("home-line")).toHaveText("1月1日 星期五");

    await pointAndClick(window, noteTab);
    await expect(column.locator(".note-column-sent-time").first()).toContainText("2026年12月31日");
  } finally {
    await app.close();
  }
});
