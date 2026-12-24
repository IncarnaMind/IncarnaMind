import { spawn } from "node:child_process";
import { openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { APP_ARGS, homeEnv, KEYCHAIN_ARGS } from "../../tests/helpers/home";
import {
  firstTranscriptLine,
  frontMind,
  launchApp,
  noteAskBox,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  stopMeeting,
} from "../app";
import { launchEnvironment, standIns } from "../launchEnvironment";
import { mainExecutable } from "../lifecycle";
import { writeOwnAiCheckConfig, writeOwnAiScenario } from "../ownAiStandIn";
import { type Counts, folderSizes, readMain, readWindow } from "./leftOpenProbe";
import {
  allProcesses,
  endProcess,
  freeze,
  processTree,
  rolesOf,
  showWindow,
  stillRunning,
  tellTree,
  total,
  used,
} from "./leftOpenProcesses";
import {
  type Core,
  type Day,
  failed,
  folders,
  makeFolders,
  OUT,
  openDocument,
  openNote,
  run,
  STEPS,
  say,
  start,
  timings,
  VIEWER,
} from "./leftOpenSteps";

test.use({ trace: "off", video: "off", screenshot: "off" });
test.skip(process.platform !== "win32", "Windows only");

test.beforeEach(makeFolders);
test.afterEach(async () => {
  await writeOwnAiCheckConfig(folders.ai, null).catch(() => undefined);
  for (const folder of Object.values(folders))
    await removeDataFolder(folder).catch((error) => say(`KEPT ${folder}: ${String(error)}`));
});

const MINUTE = 60_000;
const minutes = (ms: number) => Math.round(ms / 6_000) / 10;
const pidOf = (app: ElectronApplication) => app.evaluate(() => process.pid);
const treeOf = async (app: ElectronApplication) => processTree(await pidOf(app));
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const occasional = new Set(["a short meeting", "a second window"]);

const windowsNow = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((each) => /index\.html\?.*window=/.test(each.webContents.getURL()))
      .map((each) => `${each.isMinimized() ? "minimised" : each.isVisible() ? "shown" : "hidden"}`)
      .join(","),
  );
const minimise = (app: ElectronApplication, on: boolean) =>
  app.evaluate(({ BrowserWindow }, down) => {
    for (const each of BrowserWindow.getAllWindows())
      if (/index\.html\?.*window=/.test(each.webContents.getURL())) {
        if (down) each.minimize();
        else {
          each.restore();
          each.focus();
        }
      }
  }, on);

async function measure(day: Day, title: string) {
  const main = await readMain(day.app);
  const page: Counts = await readWindow(day.app, day.window);
  await wait(1_000);
  const roles = await rolesOf(day.app);
  const tree = await treeOf(day.app);
  const data = Object.values(folderSizes(folders.data)).reduce((sum, each) => sum + each.bytes, 0);
  say(
    `MEMORY ${title} | all ${total(tree, "privateMb")} MB private, ${total(tree, "workingMb")} MB working, ${total(tree, "handles")} handles, ${tree.length} processes | main heap ${main.main.heap} MB, rss ${main.main.rss} | window heap ${page.heapMb} MB, ${page.nodes} nodes, ${page.listeners} listeners | AbortSignals ${main.kinds["live AbortSignal"]}, Timeouts ${main.kinds["live Timeout"]} | data ${Math.round(data / 1_048_576)} MB`,
  );
  say(`  ${tellTree(tree, roles)}`);
}

type Work = "question" | "check" | "recording";

interface Begun {
  works: Work[];
  recordingFrom: number;
  asleepMs: number;
}

const lastTurn = (window: Page, mind: string) =>
  window.evaluate(async (id) => {
    const core = (globalThis as unknown as Core).incarnamind;
    const conversation = await core.latestNoteConversation(id);
    if (!conversation) return { count: 0, outcome: "none" };
    const turns = await core.noteConversation(conversation);
    return { count: turns.length, outcome: turns.at(-1)?.outcome ?? "none" };
  }, mind);

async function closeTabs(window: Page) {
  for (let at = 0; at < 6; at++) {
    if ((await window.locator('[role="tab"]').count()) <= 1) break;
    await window.keyboard.press("ControlOrMeta+w");
    await wait(200);
  }
}

async function begin(day: Day, works: Work[], key: string): Promise<Begun> {
  const { window } = day;
  if (works.includes("check")) {
    await writeOwnAiCheckConfig(folders.ai, { mode: "wait" });
    await openDocument(day, day.documents.report, VIEWER.pdf);
    const button = window.getByTestId("file-check").getByTestId("note-check");
    const state = await button.getAttribute("data-state");
    await pointAndClick(window, button);
    if (state !== "check")
      await pointAndClick(
        window,
        window.getByTestId("file-check-card").getByTestId("file-check-again"),
      );
    await expect(button).toHaveAttribute("data-state", /running|checking/, { timeout: 20_000 });
    await window.keyboard.press("Escape");
  }
  if (works.includes("question")) {
    await writeOwnAiScenario(folders.ai, { mode: "plain-reply", gated: true, key });
    await openNote(day, day.notes[0] ?? "");
    await pointAndClick(window, noteAskBox(window).getByTestId("note-ask-input"));
    await window.keyboard.type("What do the tide tables say?");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("note-ask-stop").first()).toBeVisible({ timeout: 20_000 });
    await wait(1_500);
  }
  let recordingFrom = 0;
  if (works.includes("recording")) {
    await recordMeeting(window);
    recordingFrom = Date.now();
    await firstTranscriptLine(window);
  }
  return { works, recordingFrom, asleepMs: 0 };
}

const letGo = async (key: string) => {
  writeFileSync(join(folders.ai, `step.${key}`), "1\n");
  await writeOwnAiCheckConfig(folders.ai, null);
};

async function sleepAndWake(day: Day, ms: number): Promise<void> {
  const pids = (await treeOf(day.app)).map((each) => each.pid);
  await day.app.evaluate(({ powerMonitor }) => void powerMonitor.emit("suspend"));
  await wait(1_500);
  say(`  ASLEEP ${minutes(ms)} min: ${freeze(pids, ms)}`);
  await day.app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));
}

/** Whether what crossed the hidden time ended as it should; each line says so or what it found. */
async function end(day: Day, begun: Begun, title: string) {
  const { window } = day;
  const tell = (work: Work, good: boolean, found: string) => {
    say(`${good ? "ENDED" : "WRONG"} ${title}, ${work}: ${found}`);
    if (!good) wrong++;
  };
  if (begun.works.includes("recording")) {
    const meetings = () =>
      window.evaluate(async () =>
        (await (globalThis as unknown as Core).incarnamind.listMeetings()).map((each) => ({
          status: each.status,
          recordedMs: each.recordedMs,
          transcript: each.transcript?.state,
          lines: each.transcript?.lines,
          startedAt: String((each as { startedAt?: unknown }).startedAt ?? ""),
        })),
      );
    const running = (await meetings()).find((each) => each.status === "recording");
    let found = `recording after waking: ${running !== undefined}`;
    let good = running !== undefined;
    if (running) {
      await pointAndClick(
        window,
        window.getByTestId("meeting-foot").locator(":visible").first(),
      ).catch(() => undefined);
      try {
        await stopMeeting(window);
        const awake = Date.now() - begun.recordingFrom - begun.asleepMs;
        await expect
          .poll(
            async () =>
              (await meetings()).every(
                (each) => each.status === "stopped" && each.transcript === "saved",
              ),
            { timeout: 60_000 },
          )
          .toBe(true)
          .catch(() => undefined);
        const saved = (await meetings()).reduce((a, b) => (a.recordedMs > b.recordedMs ? a : b));
        good = saved.transcript === "saved" && Math.abs(saved.recordedMs - awake) < 20_000;
        found += `, recorded ${Math.round(saved.recordedMs / 1000)} s of ${Math.round(awake / 1000)} s awake, transcript ${saved.transcript}, ${saved.lines} lines`;
      } catch (error) {
        good = false;
        found += `, stop failed: ${String(error).slice(0, 300)}`;
      }
    }
    tell("recording", good, found);
  }
  if (begun.works.includes("question")) {
    const turn = await lastTurn(window, day.notes[0] ?? "");
    await openNote(day, day.notes[0] ?? "");
    const stops = await window.getByTestId("note-ask-stop").count();
    tell(
      "question",
      turn.outcome === "landed" && stops === 0,
      `outcome ${turn.outcome}, Stop shown ${stops}`,
    );
  }
  if (begun.works.includes("check")) {
    await openDocument(day, day.documents.report, VIEWER.pdf);
    const button = window.getByTestId("file-check").getByTestId("note-check");
    await expect(button)
      .not.toHaveAttribute("data-state", /^(running|checking)$/, { timeout: 30_000 })
      .catch(() => undefined);
    const state = await button.getAttribute("data-state");
    const words = (await button.innerText()).replace(/\s+/g, " ");
    tell(
      "check",
      !/^(running|checking|check|failed|stopped)$/.test(state ?? ""),
      `state ${state}, “${words}”`,
    );
  }
  await window
    .screenshot({ path: join(OUT, `${title.replace(/\W+/g, "-")}.png`) })
    .catch(() => undefined);
  await writeOwnAiScenario(folders.ai, { mode: "plain-reply" });
  await closeTabs(window);
}

let wrong = 0;
const EACH: Work[][] = [["question"], ["check"], ["recording"], ["question", "check", "recording"]];

for (const [title, plan] of Object.entries({
  briefly: {
    documents: 60,
    cycles: 1,
    shownMs: 1.5 * MINUTE,
    sleepMs: 0.5 * MINUTE,
    idleMs: MINUTE,
  },
  whole: {
    documents: 2000,
    cycles: 4,
    shownMs: 15 * MINUTE,
    sleepMs: 7 * MINUTE,
    idleMs: 5 * MINUTE,
  },
}))
  test(`the long day on Windows, ${title}`, async () => {
    test.setTimeout(340 * MINUTE);
    wrong = 0;
    const day = await start({ documents: plan.documents, longWords: 240 });
    const { app, window } = day;
    let tree = await treeOf(app);
    let quit = false;
    try {
      say(
        `APP packaged ${await app.evaluate(({ app: it }) => it.isPackaged)}, Note of ${(await window.evaluate(async (id) => (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).find((each) => each.id === id)?.title, day.notes[2])) ?? "?"}`,
      );
      await wait(20_000);
      await measure(day, "at the start");
      say(`TIMES at the start ${JSON.stringify(await timings(day))}`);
      for (let cycle = 0; cycle < plan.cycles; cycle++) {
        const until = Date.now() + plan.shownMs;
        let rounds = 0;
        while (Date.now() < until) {
          for (const name of Object.keys(STEPS))
            if (!occasional.has(name) || rounds % 5 === 0) await run(day, name);
          rounds++;
          await wait(1_000);
        }
        await wait(5_000);
        await measure(day, `block ${cycle + 1}, ${rounds} rounds`);
        say(`TIMES block ${cycle + 1} ${JSON.stringify(await timings(day))}`);

        const works = plan.cycles === 1 ? (EACH[3] ?? []) : (EACH[cycle] ?? []);
        const key = `hidden-${cycle}`;
        const begun = await begin(day, works, key);
        await minimise(app, true);
        await wait(30_000);
        say(
          `HIDDEN ${cycle + 1}: window ${await windowsNow(app)}, page ${await window.evaluate(() => document.visibilityState)}, with ${works.join(", ")}`,
        );
        const asleepFrom = Date.now();
        await sleepAndWake(day, plan.sleepMs);
        begun.asleepMs = Date.now() - asleepFrom;
        await wait(30_000);
        const during = works.includes("question")
          ? await lastTurn(window, day.notes[0] ?? "")
          : undefined;
        if (during) say(`  after waking, before the answer: ${JSON.stringify(during)}`);
        await letGo(key);
        await wait(works.includes("recording") ? 60_000 : 30_000);
        if (!works.includes("recording")) {
          const roles = await rolesOf(app);
          const before = await treeOf(app);
          await wait(plan.idleMs);
          const after = await treeOf(app);
          say(
            `IDLE minimised ${minutes(plan.idleMs)} min: ${JSON.stringify(used(before, after, roles))}`,
          );
        }
        await minimise(app, false);
        await wait(3_000);
        say(
          `  back: window ${await windowsNow(app)}, page ${await window.evaluate(() => document.visibilityState)}`,
        );
        await end(day, begun, `hidden time ${cycle + 1}`);
        await measure(day, `after hidden time ${cycle + 1}`);
      }
      say(`TIMES at the end ${JSON.stringify(await timings(day))}`);
      await wait(60_000);
      await measure(day, "at the end, a minute later");
      tree = await treeOf(app);
      quit = true;
      const from = Date.now();
      await app.close();
      say(`QUIT after the day took ${Date.now() - from} ms`);
      for (const at of [2_000, 10_000]) {
        await wait(at);
        const left = stillRunning(tree);
        say(`LEFT ${at / 1000} s after: ${left.length} ${tellTree(left)}`);
        if (at === 10_000) expect(left).toEqual([]);
      }
    } finally {
      if (!quit) await app.close();
    }
    expect(wrong).toBe(0);
    expect(failed).toBe(0);
  });

for (const how of ["quit", "ended in Task Manager"] as const)
  test(`what stays on Windows after the app is ${how}`, async () => {
    test.setTimeout(60 * MINUTE);
    let still = 0;
    const day = await start({ documents: 0 });
    for (const works of [[], ...EACH] as Work[][]) {
      const title = works.join(", ") || "nothing";
      const key = `quit-${title.replace(/\W+/g, "-")}`;
      await begin(day, works, key);
      const roles = await rolesOf(day.app);
      const tree = await treeOf(day.app);
      say(`${how} with ${title}: ${tree.map((each) => roles[each.pid] ?? each.name).join(", ")}`);
      const from = Date.now();
      if (how === "quit") await day.app.close();
      else {
        const pid = await pidOf(day.app);
        endProcess(pid);
        await expect
          .poll(() => allProcesses().some((each) => each.pid === pid), { timeout: 20_000 })
          .toBe(false);
      }
      say(`  gone after ${Date.now() - from} ms`);
      for (const at of [2_000, 8_000, 20_000]) {
        await wait(at);
        const left = stillRunning(tree);
        say(
          `  LEFT after ${at / 1000} s more: ${left.length} ${left.map((each) => `${each.name} (parent ${tree.find((one) => one.pid === each.parent)?.name ?? "?"})`).join(", ")}`,
        );
        if (at === 20_000) still += left.length;
        if (left.length === 0) break;
      }
      const again = await launchApp(folders.data, {
        home: folders.home,
        ownAi: join(folders.bin, "claude.cmd"),
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: folders.ai },
        transcriber: { theirLines: ["The ramp works start on the third of March."] },
      });
      day.app = again.app;
      day.window = again.window;
      await closeTabs(day.window);
      const turn = await lastTurn(day.window, day.notes[0] ?? "");
      const meetings = await day.window.evaluate(async () =>
        (await (globalThis as unknown as Core).incarnamind.listMeetings()).map(
          (each) =>
            `${each.status} ${Math.round(each.recordedMs / 1000)} s ${each.transcript?.state}`,
        ),
      );
      await wait(15_000);
      const later = stillRunning(tree);
      say(
        `  LEFT 15 s after it opened again: ${later.length} ${later.map((each) => each.name).join(", ")}`,
      );
      for (const each of later) endProcess(each.pid);
      await letGo(key);
      await writeOwnAiScenario(folders.ai, { mode: "plain-reply" });
      say(`  opened again: last question ${turn.outcome}, recordings ${JSON.stringify(meetings)}`);
    }
    await day.app.close();
    expect(still).toBe(0);
  });

for (const [title, documents, ms] of [
  ["briefly", 60, MINUTE],
  ["for ten minutes", 2000, 10 * MINUTE],
] as const)
  test(`nothing happening on Windows, ${title}`, async () => {
    test.setTimeout(150 * MINUTE);
    const day = await start({ documents, longWords: 240 });
    await day.window.evaluate(() =>
      (globalThis as unknown as Core).incarnamind.updateSettings({ device: { keepRunning: true } }),
    );
    await openNote(day, day.notes[2] ?? "");
    await expect(frontMind(day.window)).toBeVisible();
    await wait(10_000);
    await day.app.close();
    const log = openSync(join(OUT, "idle-app.log"), "a");
    const started = spawn(mainExecutable(), [...KEYCHAIN_ARGS, ...APP_ARGS], {
      stdio: ["ignore", log, log],
      env: launchEnvironment({
        ...homeEnv(folders.home),
        INCARNAMIND_DATA_DIR: folders.data,
        INCARNAMIND_TEST_AUDIO: "fake",
        INCARNAMIND_TEST_OWN_AI: join(folders.bin, "claude.cmd"),
        INCARNAMIND_TEST_AGENT_APPS: "[]",
        ...standIns(),
        INCARNAMIND_STRESS_SCENARIO_DIR: folders.ai,
      }),
    });
    const pid = started.pid ?? 0;
    const ended = new Promise<void>((done) => started.once("exit", () => done()));
    const opened = processTree(pid);
    await wait(2 * MINUTE);
    say(`OPENING, two minutes: ${JSON.stringify(used(opened, processTree(pid)))}`);
    const stretch = async (name: string) => {
      const before = processTree(pid);
      const computer = allProcesses();
      await wait(ms);
      const after = processTree(pid);
      const uses = used(before, after);
      const cpu = uses.reduce((sum, each) => sum + each.cpuS, 0);
      say(
        `IDLE ${name}, ${minutes(ms)} min: ${Math.round(cpu * 100) / 100} s of processor (${Math.round((cpu / (ms / 1000)) * 10_000) / 100}% of a core), ${uses.reduce((sum, each) => sum + each.writtenKb, 0)} KB written, ${total(after, "privateMb")} MB private`,
      );
      say(`  ${JSON.stringify(uses)}`);
      say(
        `  new processes meanwhile: ${
          after
            .filter((each) => !before.some((was) => was.pid === each.pid))
            .map((each) => each.name)
            .join(", ") || "none"
        }`,
      );
      say(`  the computer: ${JSON.stringify(used(computer, allProcesses()).slice(0, 4))}`);
    };
    await stretch("in front");
    say(showWindow(pid, 6));
    await wait(20_000);
    await stretch("minimised");
    say(showWindow(pid, 9));
    const tree = processTree(pid);
    process.kill(pid);
    await ended;
    await wait(10_000);
    say(
      `LEFT after it was ended: ${
        stillRunning(tree)
          .map((each) => each.name)
          .join(", ") || "none"
      }`,
    );
  });
