import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../../src/core/api";
import { meetingFolder } from "../../../src/core/meetings/audioFiles";
import { WorkbookBuilder } from "../../../tests/helpers/financeWorkbooks";
import { plainDeck } from "../../../tests/helpers/pptx";
import { processRunning } from "../../../tests/helpers/processRunning";
import { paragraph, wordFile } from "../../../tests/helpers/word";
import { openDocumentFromAll, openFromAllByKey } from "../../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  dismissChatSetup,
  pointAndClick,
  recordMeeting,
  setLanguage,
  setWindowSize,
  stopMeeting,
  writeNote,
} from "../../app";
import {
  type OwnAiCheckConfig,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../../ownAiStandIn";
import {
  buildLongCallTurns,
  compareTranscriptToScript,
  type RenderedTurn,
  SAMPLE_RATE,
} from "./audio";
import {
  AUDIO_CACHE_DIR,
  closeMeetingApp,
  configureLocalMeetings,
  connectOwnAiClaude,
  createStressFolder,
  installOwnAiClaudeShim,
  installScriptedCapture,
  launchMeetingApp,
  REPO_ROOT,
  readSavedVtt,
  removeStressFolder,
  seedSpeechModels,
  waitForMeetingSaved,
} from "./harness";

/*
 * An hour before a deadline (#5048): a meeting records while three checks run, a Note's
 * conversation writes, a Linked folder brings in thirty files and the User types.
 */

type Language = "en" | "zh-CN";
const RESULTS = join(REPO_ROOT, "eval/results/stress-meetings-metrics");
const MINUTES = Number(process.env.BUSY_MINUTES ?? 1.5);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function keep(name: string, payload: unknown): Promise<void> {
  await mkdir(RESULTS, { recursive: true });
  await writeFile(join(RESULTS, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`[${name}] ${JSON.stringify(payload)}`);
}

async function shot(window: Page, name: string): Promise<void> {
  await mkdir(RESULTS, { recursive: true });
  await window.screenshot({ path: join(RESULTS, `${name}.png`) });
}

const PLACES = {
  en: ["Aldermoor", "Birkfield", "Castlewick", "Dunmere", "Eastbrook", "Farrowdale"],
  "zh-CN": ["奥德穆尔", "伯克菲尔德", "卡斯尔威克", "邓米尔", "东溪", "法罗代尔"],
} as const;

interface Fact {
  place: string;
  week: number;
  crates: number;
}

const FACTS = (language: Language): Fact[] =>
  Array.from({ length: 72 }, (_, index) => ({
    place: PLACES[language][index % 6] ?? "",
    week: Math.floor(index / 6) + 1,
    crates: 2000 + index * 37,
  }));

const sentence = (language: Language, { place, week, crates }: Fact, wrong = false) =>
  language === "en"
    ? `The ${place} depot handled ${wrong ? crates + 5 : crates} crates in week ${week}.`
    : `${place}仓库在第${week}周处理了${wrong ? crates + 5 : crates}箱货物。`;

/** The ledger says it in other words: a file that repeats another word for word is left out as its copy (#4244). */
const ledgerLine = (language: Language, { place, week, crates }: Fact) =>
  language === "en"
    ? `Week ${week}: ${crates} crates went through the ${place} depot.`
    : `第${week}周，${place}仓库经手${crates}箱货物。`;

const partTitle = (language: Language, part: number) =>
  language === "en" ? `Part ${part}` : `第${part}部分`;

const label = (language: Language, { place, week }: Fact) =>
  language === "en" ? `${place} depot, week ${week}, crates` : `${place}仓库第${week}周箱数`;

/** What a careful model answers for every line of the files, so each item's result is known. */
const TRUTH = (language: Language): NonNullable<OwnAiCheckConfig["truth"]> => [
  ...Array.from({ length: 12 }, (_, slide) => ({
    match: partTitle(language, slide + 1),
    verdict: "nothing to check" as const,
  })),
  ...FACTS(language).flatMap((fact) => {
    const source = ledgerLine(language, fact);
    const said = { verdict: "supported", sourceQuote: source, explanation: "The ledger says so." };
    return [
      { ...said, match: sentence(language, fact) },
      {
        match: sentence(language, fact, true),
        verdict: "contradicted",
        sourceQuote: source,
        explanation: `The ledger says ${fact.crates}.`,
        change: { replace: String(fact.crates + 5), with: String(fact.crates) },
      },
      { ...said, match: label(language, fact) },
    ];
  }),
];

const NAMES = {
  en: {
    ledger: "Depot ledger.md",
    report: "Quarter report.docx",
    workbook: "Quarter figures.xlsx",
    deck: "Quarter review.pptx",
    folder: "New arrivals",
    typed: "Before the deadline",
    asked: "Summary for the board",
  },
  "zh-CN": {
    ledger: "仓库台账.md",
    report: "季度报告.docx",
    workbook: "季度数据.xlsx",
    deck: "季度回顾.pptx",
    folder: "新到资料",
    typed: "截止前的笔记",
    asked: "给董事会的摘要",
  },
} as const;

/** How many of each file's lines are wrong: a result on the wrong item shows in the count. */
const WRONG = { report: 5, workbook: 0, deck: 3 };

function files(language: Language): Record<string, Uint8Array | string> {
  const facts = FACTS(language);
  const names = NAMES[language];
  const book = new WorkbookBuilder();
  const sheet = book.sheet(language === "en" ? "Crates" : "箱数");
  sheet.text("A1", language === "en" ? "Depot and week" : "仓库与周");
  sheet.text("B1", language === "en" ? "Crates handled" : "处理箱数");
  for (const [index, fact] of facts.slice(0, 60).entries()) {
    sheet.text(`A${index + 2}`, label(language, fact));
    sheet.number(`B${index + 2}`, fact.crates);
  }
  return {
    [names.ledger]: `# ${names.ledger}\n\n${facts.map((fact) => ledgerLine(language, fact)).join("\n\n")}\n`,
    [names.report]: wordFile({
      body: facts
        .map((fact, index) => paragraph(sentence(language, fact, index < WRONG.report)))
        .join(""),
    }),
    [names.workbook]: book.xlsx(),
    [names.deck]: plainDeck(
      Array.from({ length: 12 }, (_, slide) => ({
        title: partTitle(language, slide + 1),
        lines: facts
          .slice(slide * 5, slide * 5 + 5)
          .map((fact, line) => sentence(language, fact, slide * 5 + line < WRONG.deck)),
      })),
    ),
  };
}

const evaluateCore = <T>(window: Page, name: string, ...args: unknown[]): Promise<T> =>
  window.evaluate(
    ([method, given]) => {
      const core = (globalThis as unknown as { incarnamind: Record<string, unknown> }).incarnamind;
      return (core[method as string] as (...each: unknown[]) => Promise<unknown>)(
        ...(given as unknown[]),
      );
    },
    [name, args] as const,
  ) as Promise<T>;

interface Stage {
  app: ElectronApplication;
  window: Page;
  dataDir: string;
  sources: string;
  scenarioDir: string;
  language: Language;
  typedId: string;
  askedId: string;
  documents: Record<"report" | "workbook" | "deck", { id: string; hash: string }>;
}

async function setUp(language: Language, folders: string[]): Promise<Stage> {
  const make = async (name: string) => {
    const folder = await createStressFolder(name);
    folders.push(folder);
    return folder;
  };
  const dataDir = await createStressFolder("busy-data");
  const [sources, bin, scenarioDir] = [
    await make("busy-sources"),
    await make("busy-bin"),
    await make("busy-scenario"),
  ];
  await seedSpeechModels(dataDir);
  const names = NAMES[language];
  for (const [name, bytes] of Object.entries(files(language)))
    await writeFile(join(sources, name), bytes);
  const arrivals = join(sources, names.folder);
  await mkdir(arrivals);
  for (let index = 1; index <= 30; index += 1) {
    const text = Array.from(
      { length: 400 },
      (_, line) => `Arrival ${index}, line ${line}: crates were moved between the two sheds.`,
    ).join("\n\n");
    await writeFile(join(arrivals, `Arrival ${index}.md`), `# Arrival ${index}\n\n${text}\n`);
  }
  const { app, window } = await launchMeetingApp(dataDir, {
    ownAi: await installOwnAiClaudeShim(bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await setLanguage(window, language);
  await configureLocalMeetings(window);
  await installScriptedCapture(app);
  await countPlayed(app);
  await connectOwnAiClaude(window);
  await addDocuments(
    window,
    [names.ledger, names.report, names.workbook, names.deck].map((name) => join(sources, name)),
  );
  const listed = await evaluateCore<Awaited<ReturnType<CoreBridge["listDocuments"]>>>(
    window,
    "listDocuments",
  );
  const of = (name: string) => {
    const found = listed.find((each) => each.path.endsWith(name));
    if (!found) throw new Error(`No Document ${name}`);
    return { id: found.id, hash: found.contentHash };
  };
  return {
    app,
    window,
    dataDir,
    sources,
    scenarioDir,
    language,
    typedId: await writeNote(window, names.typed, [{ text: "." }]),
    askedId: await writeNote(window, names.asked, [{ text: names.asked }]),
    documents: { report: of(names.report), workbook: of(names.workbook), deck: of(names.deck) },
  };
}

/** Counts the sound the scripted capture hands over, to hold the kept audio against. */
const countPlayed = (app: ElectronApplication) =>
  app.evaluate(() => {
    const holder = globalThis as unknown as {
      played: Record<string, number>;
      incarnamindFakeAudio: {
        start(
          request: unknown,
          sink: {
            audio(source: string, samples: Int16Array, at: number): void;
            state(source: string, state: string): void;
          },
        ): unknown;
      };
    };
    holder.played = { microphone: 0, system: 0 };
    const start = holder.incarnamindFakeAudio.start;
    holder.incarnamindFakeAudio.start = (request, sink) =>
      start(request, {
        audio(source, samples, at) {
          holder.played[source] = (holder.played[source] ?? 0) + samples.length;
          sink.audio(source, samples, at);
        },
        state: (source, state) => sink.state(source, state),
      });
  });

const QUEUED_AHEAD_MS = 60_000;

/** Queues a script a minute ahead of the recording, each turn with silence on the other side. */
async function playAll(app: ElectronApplication, turns: readonly RenderedTurn[]): Promise<void> {
  const from = Date.now();
  let queuedMs = 0;
  for (const turn of turns) {
    await pause(Math.max(0, queuedMs - QUEUED_AHEAD_MS - (Date.now() - from)));
    queuedMs += (turn.samples.length / SAMPLE_RATE) * 1000 + (turn.pauseAfterMs ?? 0);
    const quiet = Math.round(((turn.pauseAfterMs ?? 0) * SAMPLE_RATE) / 1000);
    for (let from = 0; from < turn.samples.length; from += SAMPLE_RATE * 4) {
      await app.evaluate(
        (_electron, { mine, samples }) => {
          const { enqueue } = (
            globalThis as unknown as {
              stressAudio: { enqueue(side: "microphone" | "system", samples: number[]): void };
            }
          ).stressAudio;
          const silence = new Array<number>(samples.length).fill(0);
          enqueue("microphone", mine ? samples : silence);
          enqueue("system", mine ? silence : samples);
        },
        {
          mine: turn.side === "me",
          samples: Array.from(turn.samples.subarray(from, from + SAMPLE_RATE * 4)),
        },
      );
    }
    await app.evaluate((_electron, count) => {
      const { enqueue } = (
        globalThis as unknown as {
          stressAudio: { enqueue(side: "microphone" | "system", samples: number[]): void };
        }
      ).stressAudio;
      enqueue("microphone", new Array<number>(count).fill(0));
      enqueue("system", new Array<number>(count).fill(0));
    }, quiet);
  }
}

interface Stalls {
  longestMs: number;
  over100: number;
  over250: number;
  worst: { atMs: number; ms: number }[];
}

/** With BUSY_PROFILE set, a CPU profile of the main process, to find what a stall was. */
const profileMain = (app: ElectronApplication, stop: boolean): Promise<string> =>
  app.evaluate(async (_electron, ending) => {
    const holder = globalThis as unknown as { profiler?: import("node:inspector").Session };
    const { Session } = process.getBuiltinModule("node:inspector");
    holder.profiler ??= new Session();
    const session = holder.profiler;
    const post = (method: string) =>
      new Promise<unknown>((resolve, reject) =>
        session.post(method, (error: Error | null, result?: object) =>
          error ? reject(error) : resolve(result),
        ),
      );
    if (ending) return JSON.stringify(await post("Profiler.stop"));
    session.connect();
    await post("Profiler.enable");
    await post("Profiler.start");
    return "";
  }, stop);

/** How late a 10 ms timer ran, in the main process and in the window, and how long keys took. */
async function watchStalls(app: ElectronApplication, window: Page): Promise<void> {
  const begin = () => {
    const held = { gaps: [] as { atMs: number; ms: number }[], last: performance.now() };
    const from = held.last;
    const timer = setInterval(() => {
      const now = performance.now();
      const late = now - held.last - 10;
      held.last = now;
      if (late > 30) held.gaps.push({ atMs: Math.round(now - from), ms: Math.round(late) });
    }, 10);
    Object.assign(globalThis, {
      stalls: () => {
        clearInterval(timer);
        return held.gaps;
      },
    });
  };
  await app.evaluate(begin);
  await window.evaluate(begin);
  await window.evaluate(() => {
    const keys: number[] = [];
    Object.assign(globalThis, { keyTimes: keys });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === "keydown" || entry.name === "input") keys.push(entry.duration);
    }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
  });
}

/** The same in a process that does nothing else: when it is late too, the computer was, not the app. */
function watchComputer(): () => Stalls {
  const child = spawn(process.execPath, [
    "-e",
    `const from = performance.now(); let last = from;
     setInterval(() => {
       const now = performance.now(), ms = Math.round(now - last - 10);
       last = now;
       if (ms > 30) console.log(JSON.stringify({ atMs: Math.round(now - from), ms }));
     }, 10);
     process.stdin.resume().on("end", () => process.exit());`,
  ]);
  let late = "";
  child.stdout.on("data", (text) => {
    late += text;
  });
  return () => {
    child.kill();
    return summed(
      late
        .split("\n")
        .slice(0, -1)
        .map((line) => JSON.parse(line)),
    );
  };
}

const summed = (gaps: { atMs: number; ms: number }[]): Stalls => ({
  longestMs: Math.max(0, ...gaps.map((each) => each.ms)),
  over100: gaps.filter((each) => each.ms > 100).length,
  over250: gaps.filter((each) => each.ms > 250).length,
  worst: gaps.toSorted((a, b) => b.ms - a.ms).slice(0, 6),
});

async function readStalls(app: ElectronApplication, window: Page) {
  const read = () =>
    (globalThis as unknown as { stalls(): { atMs: number; ms: number }[] }).stalls();
  const keys = (
    await window.evaluate(() => (globalThis as unknown as { keyTimes: number[] }).keyTimes)
  ).toSorted((a, b) => a - b);
  return {
    main: summed(await app.evaluate(read)),
    window: summed(await window.evaluate(read)),
    keys: {
      over16: keys.length,
      over100: keys.filter((each) => each > 100).length,
      longestMs: keys.at(-1) ?? 0,
    },
  };
}

interface Program {
  pid: number;
  kind: "check" | "conversation" | "meeting" | "server";
  at: number;
}

const programs = ({ scenarioDir }: Pick<Stage, "scenarioDir">): Program[] => {
  const path = join(scenarioDir, "programs.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Program);
};

/** When each process that runs now under one of these numbers started. */
function startTimes(pids: number[]): Map<number, number> {
  const { stdout, error } = spawnSync("ps", ["-o", "pid=,lstart=", "-p", pids.join(",")], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  if (error) throw error;
  return new Map(
    stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [, pid, started = ""] = /^\s*(\d+)\s+(.+)$/.exec(line) ?? [];
        return [Number(pid), Date.parse(started)] as const;
      }),
  );
}

/** macOS gives an ended program's number to another process within the hour, one that started later. */
const runningPrograms = (stage: Pick<Stage, "scenarioDir">, kind?: Program["kind"]) => {
  const all = programs(stage).filter((each) => !kind || each.kind === kind);
  if (all.length === 0) return [];
  const started = startTimes(all.map((each) => each.pid));
  return all.filter((each) => (started.get(each.pid) ?? Number.POSITIVE_INFINITY) <= each.at);
};

const appProcesses = (app: ElectronApplication) =>
  app.evaluate(({ app: electron }) =>
    electron.getAppMetrics().map((each) => ({
      pid: each.pid,
      type: each.serviceName || each.type,
      kb: each.memory.workingSetSize,
    })),
  );

async function audioKept(dataDir: string, meetingId: string): Promise<Record<string, number>> {
  const folder = meetingFolder(dataDir, meetingId);
  const kept: Record<string, number> = {};
  for (const name of await readdir(folder)) {
    if (!name.endsWith(".wav")) continue;
    const side = name.startsWith("microphone") ? "microphone" : "system";
    const { size } = await stat(join(folder, name));
    kept[side] = (kept[side] ?? 0) + (size - 44) / 2 / SAMPLE_RATE;
    kept.files = (kept.files ?? 0) + 1;
  }
  return kept;
}

const recordingId = async (window: Page): Promise<string> => {
  const meetings = await evaluateCore<Awaited<ReturnType<CoreBridge["listMeetings"]>>>(
    window,
    "listMeetings",
  );
  return meetings.find((each) => each.status === "recording")?.id ?? "";
};

const checkButton = (window: Page) => window.getByTestId("file-check").getByTestId("note-check");

async function pressCheck(stage: Stage, which: keyof Stage["documents"]): Promise<void> {
  await openDocumentFromAll(stage.window, NAMES[stage.language][which].replace(/\.\w+$/, ""));
  const button = checkButton(stage.window);
  await expect(button).toBeVisible();
  await pointAndClick(stage.window, button);
}

const checkStates = async (stage: Stage) => {
  const kinds = ["report", "workbook", "deck"] as const;
  const states = await evaluateCore<Awaited<ReturnType<CoreBridge["checkStates"]>>>(
    stage.window,
    "checkStates",
    kinds.map((kind) => ({ kind: "file", documentId: stage.documents[kind].id })),
  );
  return Object.fromEntries(
    kinds.map((kind, index) => {
      const state = states[index];
      return [
        kind,
        state && {
          kind: state.kind,
          done: state.done,
          total: state.total,
          look: state.look,
          ...(state.partly && { partly: true }),
        },
      ];
    }),
  );
};

const editorOf = (window: Page) => window.locator('[data-testid="mind-editor"]:visible').first();

const WORDS = {
  en: "The board wants one page on the depots by five, with the weekly crates and no surprises. ",
  "zh-CN": "董事会五点前要一页关于仓库的说明，列出每周箱数，不要有意外。",
} as const;

const SENTENCES_A_PARAGRAPH = 6;
const evenlySpaced = (text: string) => text.replace(/\s+/g, " ").trim();

/** Types as a person does, in paragraphs, all the while given, and returns what was typed. */
async function typeFor(window: Page, language: Language, until: number): Promise<string> {
  let typed = "";
  for (let sentence = 1; Date.now() < until; sentence += 1) {
    for (const letter of WORDS[language]) {
      await window.keyboard.type(letter);
      typed += letter;
      await pause(90);
      if (Date.now() >= until) break;
    }
    if (sentence % SENTENCES_A_PARAGRAPH === 0) {
      await window.keyboard.press("Enter");
      typed += "\n";
    }
  }
  return typed;
}

/** Asks in the Note's own box, and leaves its conversation working. */
async function ask({ window, askedId }: Stage, words: string): Promise<void> {
  await openFromAllByKey(window, `mind:${askedId}`);
  const input = window.locator('[data-testid="note-ask-input"]:visible').first();
  await input.click();
  await input.fill(words);
  await input.press("Enter");
  await expect(window.getByTestId("note-ask-stop").first()).toBeVisible({ timeout: 15_000 });
}

const configure = (stage: Stage, config: OwnAiCheckConfig) =>
  writeOwnAiCheckConfig(stage.scenarioDir, {
    logFile: join(stage.scenarioDir, "asked.jsonl"),
    truth: TRUTH(stage.language),
    ...config,
  });

for (const busy of [false, true]) {
  test(`B1: a recording and typing, ${busy ? "with everything running" : "with nothing else running"}`, async () => {
    const minutes = busy ? MINUTES : Math.min(MINUTES, 1.5);
    test.setTimeout((minutes * 1.5 + 14) * 60_000);
    const folders: string[] = [];
    const stage = await setUp("en", folders);
    const { app, window, dataDir, scenarioDir } = stage;
    const name = busy ? "busy-everything" : "busy-alone";
    try {
      const turns = await buildLongCallTurns(AUDIO_CACHE_DIR, "en", minutes * 60_000, 1200);
      await recordMeeting(window);
      const meetingId = await recordingId(window);
      const samples: Record<string, unknown>[] = [];
      const pressed: Record<string, unknown> = {};
      const most: Record<Program["kind"], number> = {
        check: 0,
        conversation: 0,
        meeting: 0,
        server: 0,
      };
      if (busy) {
        await configure(stage, { batchDelayMs: 12_000 });
        await writeOwnAiScenario(scenarioDir, { mode: "long-report-100-cites" }, stage.askedId);
        for (const which of ["report", "workbook", "deck"] as const) {
          const from = Date.now();
          await pressCheck(stage, which);
          await expect(checkButton(window)).toHaveAttribute("data-state", "checking");
          pressed[which] = {
            saidCheckingMs: Date.now() - from,
            words: await checkButton(window).innerText(),
          };
          await shot(window, `${name}-pressed-${which}`);
        }
        await ask(stage, "Write the long report into this note");
      }
      const playing = playAll(app, turns);
      await openFromAllByKey(window, `mind:${stage.typedId}`);
      const editor = editorOf(window);
      await expect(editor).toBeVisible();
      await editor.click();
      await window.keyboard.press("ControlOrMeta+End");
      if (process.env.BUSY_PROFILE) await profileMain(app, false);
      const computer = watchComputer();
      await watchStalls(app, window);
      const from = Date.now();
      const until = from + minutes * 60_000;
      const later: Promise<unknown>[] = [];
      if (busy) {
        later.push(evaluateCore(window, "addLinkedFolder", join(stage.sources, NAMES.en.folder)));
      }
      let sampling = true;
      const sampler = (async () => {
        while (sampling) {
          const now = runningPrograms(stage);
          for (const kind of Object.keys(most) as Program["kind"][])
            most[kind] = Math.max(most[kind], now.filter((each) => each.kind === kind).length);
          const processes = await appProcesses(app);
          samples.push({
            sec: Math.round((Date.now() - from) / 1000),
            check: now.filter((each) => each.kind === "check").length,
            conversation: now.filter((each) => each.kind === "conversation").length,
            server: now.filter((each) => each.kind === "server").length,
            appProcesses: processes.length,
            appMb: Math.round(processes.reduce((sum, each) => sum + each.kb, 0) / 1024),
            ...(busy && { states: await checkStates(stage) }),
          });
          await pause(MINUTES > 5 ? 20_000 : 4_000);
        }
      })();
      const again = (async () => {
        while (busy && MINUTES > 5 && Date.now() < until - 60_000) {
          await pause(30_000);
          for (const which of ["report", "workbook", "deck"] as const) {
            const states = await checkStates(stage);
            if (states[which]?.kind !== "checked") continue;
            await evaluateCore(window, "checkItem", {
              item: { kind: "file", documentId: stage.documents[which].id },
              again: true,
            });
          }
        }
      })();
      const typed = await typeFor(window, "en", until);
      const stalls = { ...(await readStalls(app, window)), computer: computer() };
      console.log(`[${name}] stalls ${JSON.stringify(stalls)}`);
      if (process.env.BUSY_PROFILE) {
        await mkdir(RESULTS, { recursive: true });
        await writeFile(join(RESULTS, `${name}.cpuprofile`), await profileMain(app, true));
      }
      await shot(window, `${name}-typing`);
      sampling = false;
      await Promise.all([sampler, again, playing, ...later]);
      const text = await editor.innerText();
      if (busy) {
        await expect
          .poll(async () => Object.values(await checkStates(stage)).map((each) => each?.kind), {
            timeout: 6 * 60_000,
          })
          .toEqual(["checked", "checked", "checked"]);
      }
      const states = busy ? await checkStates(stage) : undefined;
      await openFromAllByKey(window, `mind:${await meetingNote(window, meetingId)}`);
      const live = (
        await evaluateCore<Awaited<ReturnType<CoreBridge["listMeetings"]>>>(window, "listMeetings")
      ).find((each) => each.id === meetingId);
      await stopMeeting(window);
      const saved = await waitForMeetingSaved(window, meetingId, (5 + minutes / 2) * 60_000);
      const played = await app.evaluate(
        () => (globalThis as unknown as { played: Record<string, number> }).played,
      );
      const { cues, gaps, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
      const kept = await audioKept(dataDir, meetingId);
      const comparison = compareTranscriptToScript(turns, cues, rawNonMonotonicCount);
      const appPids = (await appProcesses(app)).map((each) => each.pid);
      await shot(window, `${name}-end`);
      await app.close();
      await pause(3_000);
      const left = {
        programs: runningPrograms(stage),
        app: appPids.filter(processRunning),
      };
      const playedSec = {
        microphone: (played.microphone ?? 0) / SAMPLE_RATE,
        system: (played.system ?? 0) / SAMPLE_RATE,
      };
      await keep(name, {
        minutes,
        stalls,
        most,
        pressed,
        states,
        playedSec,
        kept,
        recordedMs: saved.recordedMs,
        gaps: { meeting: saved.gaps, transcript: gaps },
        liveAtStop: { state: live?.transcript?.state, lines: live?.transcript?.lines },
        comparison,
        typedKept: evenlySpaced(text).includes(evenlySpaced(typed)),
        typedLength: typed.length,
        left,
        samples,
      });
      expect.soft(evenlySpaced(text), "what was typed").toContain(evenlySpaced(typed));
      expect.soft(left, "processes left after quitting").toEqual({ programs: [], app: [] });
      expect.soft(gaps, "gaps in the Transcript").toEqual([]);
      for (const side of ["microphone", "system"] as const) {
        expect.soft(kept[side], `the ${side}'s sound kept`).toBeCloseTo(playedSec[side], 1);
      }
      if (states) {
        expect.soft(states.report?.look, "the report's wrong lines").toBe(WRONG.report);
        expect.soft(states.deck?.look, "the deck's wrong lines").toBe(WRONG.deck);
        expect.soft(states.workbook?.look, "the workbook's wrong cells").toBe(WRONG.workbook);
      }
    } finally {
      await closeMeetingApp(app, dataDir);
      for (const folder of folders) await removeStressFolder(folder);
    }
  });
}

const meetingNote = async (window: Page, meetingId: string): Promise<string> => {
  const meetings = await evaluateCore<Awaited<ReturnType<CoreBridge["listMeetings"]>>>(
    window,
    "listMeetings",
  );
  return meetings.find((each) => each.id === meetingId)?.mindId ?? "";
};

/** What the file's Check says now, on its tab: the button, and its card if one is open. */
async function said(stage: Stage, which: keyof Stage["documents"], name: string) {
  const { window } = stage;
  await openDocumentFromAll(window, NAMES[stage.language][which].replace(/\.\w+$/, ""));
  await pause(800);
  const button = checkButton(window);
  const card = window.getByTestId("file-check-card");
  const before = {
    button: await button.innerText(),
    state: await button.getAttribute("data-state"),
    title: await button.getAttribute("title"),
    cardByItself: (await card.count()) > 0,
  };
  if (!before.cardByItself) await pointAndClick(window, button);
  await pause(600);
  await shot(window, name);
  const words = (await card.count()) > 0 ? await card.innerText() : null;
  await window.keyboard.press("Escape");
  return { ...before, card: words };
}

test("B2: Stop on one, the plan's limit, quitting and sleep with everything running (zh-CN)", async () => {
  test.setTimeout(20 * 60_000);
  const language = "zh-CN" as const;
  const folders: string[] = [];
  const stage = await setUp(language, folders);
  const { window, dataDir, scenarioDir } = stage;
  let { app } = stage;
  const report: Record<string, unknown> = {};
  try {
    const hold = join(scenarioDir, "hold");
    await writeFile(hold, "");
    await configure(stage, { holdFile: hold });
    for (const which of ["report", "workbook", "deck"] as const) await pressCheck(stage, which);
    await expect
      .poll(() => runningPrograms(stage, "check").length, { timeout: 90_000 })
      .toBeGreaterThanOrEqual(3);
    await pause(4_000);
    const before = runningPrograms(stage, "check").length;
    const from = Date.now();
    await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check-stop"));
    await expect(checkButton(window)).not.toHaveAttribute("data-state", "checking");
    const saidStoppedMs = Date.now() - from;
    await expect
      .poll(() => runningPrograms(stage, "check").length, { timeout: 30_000 })
      .toBeLessThan(before);
    const firstGoneMs = Date.now() - from;
    await pause(3_000);
    report.stop = {
      before,
      after: runningPrograms(stage, "check").length,
      saidStoppedMs,
      firstGoneMs,
      states: await checkStates(stage),
    };
    await shot(window, "busy-stop-zh");
    await pressCheck(stage, "deck");
    await pause(4_000);

    const resetsAt = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const askedBefore = askedLines(stage).length;
    await configure(stage, { limitAfter: 1, resetsAt });
    await rm(hold);
    await openFromAllByKey(window, `mind:${stage.typedId}`);
    await expect.poll(() => runningPrograms(stage, "check").length, { timeout: 120_000 }).toBe(0);
    await pause(2_000);
    await shot(window, "busy-limit-zh-elsewhere");
    report.limit = {
      states: await checkStates(stage),
      saidWhereTheUserIs: await window
        .locator('[role="status"]:visible, [role="alert"]:visible')
        .allInnerTexts(),
      report: await said(stage, "report", "busy-limit-zh-report"),
      workbook: await said(stage, "workbook", "busy-limit-zh-workbook"),
      deck: await said(stage, "deck", "busy-limit-zh-deck"),
    };

    const landed = askedLines(stage).slice(askedBefore);
    await configure(stage, { batchDelayMs: 12_000 });
    for (const which of ["report", "workbook", "deck"] as const) {
      await evaluateCore(window, "checkItem", {
        item: { kind: "file", documentId: stage.documents[which].id },
      });
    }
    await pause(6_000);
    report.afterLimit = {
      states: await checkStates(stage),
      askedWhileLimited: landed.length,
    };

    await recordMeeting(window);
    const meetingId = await recordingId(window);
    const turns = await buildLongCallTurns(AUDIO_CACHE_DIR, language, 60_000, 1200);
    const playing = playAll(app, turns);
    await writeOwnAiScenario(scenarioDir, { mode: "gate-mid-write", lang: "zh" }, stage.askedId);
    await evaluateCore(window, "addLinkedFolder", join(stage.sources, NAMES[language].folder));
    await ask(stage, "写进这篇笔记");
    await Promise.all([playing, pause(15_000)]);
    const atQuit = {
      states: await checkStates(stage),
      programs: runningPrograms(stage).map((each) => each.kind),
      documents: await readyCount(window),
    };
    await shot(window, "busy-before-quit-zh");
    const appPids = (await appProcesses(app)).map((each) => each.pid);
    const quitFrom = Date.now();
    await app.close();
    const quitMs = Date.now() - quitFrom;
    await pause(3_000);
    const left = {
      programs: runningPrograms(stage),
      app: appPids.filter(processRunning),
    };
    expect.soft(left, "processes left after quitting").toEqual({ programs: [], app: [] });

    const opened = await launchMeetingApp(dataDir, {
      ownAi: join(folders[1] ?? "", "claude"),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    app = opened.app;
    const reopened: Stage = { ...stage, app, window: opened.window };
    await setWindowSize(app, opened.window, 1440, 900);
    await pause(5_000);
    await shot(opened.window, "busy-reopened-zh");
    const first = {
      states: await checkStates(reopened),
      programs: runningPrograms(reopened).map((each) => each.kind),
      documents: await readyCount(opened.window),
      meeting: await meetingState(opened.window, meetingId),
      said: await opened.window
        .locator('[role="status"]:visible, [role="alert"]:visible')
        .allInnerTexts(),
    };
    await openFromAllByKey(opened.window, `mind:${await meetingNote(opened.window, meetingId)}`);
    await pause(1_500);
    await shot(opened.window, "busy-reopened-zh-meeting");
    await openFromAllByKey(opened.window, `mind:${stage.askedId}`);
    await pause(1_500);
    await shot(opened.window, "busy-reopened-zh-asked");
    report.quit = {
      quitMs,
      left,
      atQuit,
      first,
      report: await said(reopened, "report", "busy-reopened-zh-report"),
      deck: await said(reopened, "deck", "busy-reopened-zh-deck"),
      askedNote: (await editorTextOf(reopened, stage.askedId)).slice(0, 200),
      laterDocuments: await (async () => {
        await pause(20_000);
        return readyCount(opened.window);
      })(),
    };

    await writeFile(hold, "");
    await configure(stage, { holdFile: hold });
    const askedAwake = askedLines(stage).length;
    for (const which of ["report", "deck"] as const) {
      await evaluateCore(opened.window, "checkItem", {
        item: { kind: "file", documentId: stage.documents[which].id },
        again: true,
      });
    }
    const checksAtWork = () =>
      new Set(
        askedLines(stage)
          .slice(askedAwake)
          .map((line) => (JSON.parse(line) as { mindId: string }).mindId),
      ).size;
    await expect.poll(checksAtWork, { timeout: 90_000 }).toBe(2);
    // The other programs of each check have connected by then: asleep in the middle of that, one
    // gives up, and the check says so with Try again.
    await pause(3_000);
    await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("suspend"));
    const asleep = [
      ...(await appProcesses(app)).map((each) => each.pid),
      ...runningPrograms(reopened).map((each) => each.pid),
    ];
    // The computer asleep: every process of ours stops, and the clock has gone on an hour at waking.
    await app.evaluate(() => {
      const Before = Date;
      Object.assign(globalThis, {
        Date: class extends Before {
          constructor(...given: []) {
            if (given.length > 0) super(...given);
            else super(Before.now() + 3_600_000);
          }
          static override now() {
            return Before.now() + 3_600_000;
          }
        },
      });
      const now = performance.now.bind(performance);
      performance.now = () => now() + 3_600_000;
    });
    for (const pid of asleep) process.kill(pid, "SIGSTOP");
    await pause(20_000);
    for (const pid of asleep.toReversed()) process.kill(pid, "SIGCONT");
    await app.evaluate(({ powerMonitor }) => void powerMonitor.emit("resume"));
    await pause(3_000);
    const awake = await checkStates(reopened);
    expect.soft([awake.report?.kind, awake.deck?.kind]).toEqual(["checking", "checking"]);
    await configure(stage, {});
    await rm(hold);
    await expect
      .poll(async () => Object.values(await checkStates(reopened)).map((each) => each?.kind), {
        timeout: 4 * 60_000,
      })
      .not.toContain("checking");
    const after = await checkStates(reopened);
    expect.soft([after.report?.kind, after.deck?.kind]).toEqual(["checked", "checked"]);
    report.sleep = {
      awake,
      after,
      report: await said(reopened, "report", "busy-awake-zh-report"),
    };
  } finally {
    await keep("busy-stop-limit-quit-sleep", report);
    await closeMeetingApp(app, dataDir);
    for (const folder of folders) await removeStressFolder(folder);
  }
});

const askedLines = ({ scenarioDir }: Stage): string[] => {
  const path = join(scenarioDir, "asked.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
};

const readyCount = async (window: Page) => {
  const documents = await evaluateCore<Awaited<ReturnType<CoreBridge["listDocuments"]>>>(
    window,
    "listDocuments",
  );
  return {
    all: documents.length,
    ready: documents.filter((each) => each.status === "ready").length,
  };
};

const meetingState = async (window: Page, meetingId: string) => {
  const meetings = await evaluateCore<Awaited<ReturnType<CoreBridge["listMeetings"]>>>(
    window,
    "listMeetings",
  );
  const found = meetings.find((each) => each.id === meetingId);
  return {
    status: found?.status,
    transcript: found?.transcript,
    recordedMs: found?.recordedMs,
    gaps: found?.gaps,
  };
};

async function editorTextOf({ window }: Stage, mindId: string): Promise<string> {
  await openFromAllByKey(window, `mind:${mindId}`);
  return editorOf(window).innerText();
}
