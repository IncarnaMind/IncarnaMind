import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { longMeetingTranscript } from "../eval/ownAiLive/longMeetingTranscript";
import { eachCitation } from "../src/core/answers/citedVersions";
import { MIND_CONTENT_FIELD } from "../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../src/shared/i18n";
import { docxOf } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import { type ReferenceServices, startReferenceServices } from "../tests/helpers/referenceServices";
import { allItemByKey, documentInAll, openFolderInAll } from "./all";
import {
  acceptPlainTextKeys,
  askInNote,
  checkNote,
  claudeCodeInHome,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  markShownFor,
  motionSettled,
  type NoteBlock,
  noteAskBox,
  noteCheck,
  openExportMore,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
  transcriptSaved,
  writeNote,
} from "./app";
import { connectOwnAiStandIn, installAcpDryRunShim, installOwnAiDriverShim } from "./ownAiStandIn";
import { createJourneyCorpus, type JourneyCorpus } from "./packaged/firstHourFixtures";

/*
 * Stress pass of 2026-12-13 on the local integration branch (#4357, #4360, #4358, #4344, #4361).
 * Not for CI. Each part drives the window as a person does and logs one line per step with seconds.
 *
 *   STRESS_CLAUDE  the program used as `claude`; unset, the repo's scripted stand-in runs
 *   STRESS_OUT     where log.txt and the stills go
 *   STRESS_LANG    en (default) or zh-CN
 *   STRESS_PARTS   comma list of: big-note, one-sentence, file-refs, scanned, long-meeting,
 *                  conversation-check, bare-name (default: all)
 */

type Language = "en" | "zh-CN";
type Kind = "supported" | "contradicted" | "notFound" | "ownView";

const REAL = process.env.STRESS_CLAUDE ?? "";
const LANG: Language = /^zh/i.test(process.env.STRESS_LANG ?? "") ? "zh-CN" : "en";
const OUT = resolve(
  process.env.STRESS_OUT ?? join(tmpdir(), `incarnamind-stress-1213-${LANG}-${Date.now()}`),
);
const ALL_PARTS = [
  "big-note",
  "one-sentence",
  "file-refs",
  "scanned",
  "long-meeting",
  "conversation-check",
  "bare-name",
] as const;
type Part = (typeof ALL_PARTS)[number];
const WANTED = new Set(
  (process.env.STRESS_PARTS ?? ALL_PARTS.join(","))
    .split(",")
    .map((each) => each.trim())
    .filter(Boolean),
);
const wants = (part: Part) => WANTED.has(part);
const MINUTE = 60_000;
const CHECK_WAIT = REAL ? 90 * MINUTE : 10 * MINUTE;
const ONE_WAIT = REAL ? 10 * MINUTE : 2 * MINUTE;
const WRITE_WAIT = REAL ? 40 * MINUTE : 5 * MINUTE;
const READ_WAIT = 15 * MINUTE;
const RESULT_KEYS: Readonly<Record<string, MessageKey>> = {
  supported: "aiStatement.sentences.supported",
  contradicted: "aiStatement.sentences.contradicted",
  notFound: "aiStatement.sentences.notFound",
  unsupported: "aiStatement.sentences.unsupported",
  ownView: "aiStatement.sentences.ownView",
  needsRecheck: "aiStatement.sentences.recheck",
  notChecked: "aiStatement.sentences.notChecked",
  changed: "aiStatement.sentences.changed",
};

const t = (key: MessageKey, params?: MessageParams) => translate(LANG, key, params);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const begun = Date.now();
const failures: string[] = [];
let shownWindow: Page | null = null;
const findings: string[] = [];

function note(line: string): void {
  const text = `${((Date.now() - begun) / 1000).toFixed(1).padStart(7)}s ${line}`;
  console.log(`[s1213] ${text}`);
  appendFileSync(join(OUT, "log.txt"), `${text}\n`);
}

function finding(line: string): void {
  findings.push(line);
  note(`FINDING ${line}`);
}

async function still(window: Page, name: string): Promise<void> {
  try {
    await window.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await motionSettled(window).catch(() => undefined);
    await sleep(700);
    const path = join(OUT, `${LANG}-${name}.png`);
    await window.screenshot({ path });
    note(`still ${path}`);
  } catch (error) {
    note(`still ${name} not taken: ${String(error).split("\n")[0]}`);
  }
}

async function step(name: string, body: () => Promise<void>): Promise<boolean> {
  const started = Date.now();
  note(`---- ${name}`);
  try {
    await body();
    note(`OK   ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    return true;
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Playwright colours its messages
      .replace(/\u001b\[[0-9;]*m/g, "");
    const first = message.split("\n")[0];
    note(`FAIL ${name} (${((Date.now() - started) / 1000).toFixed(1)}s): ${first}`);
    const detail = message
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => /^(Locator|Expected|Received|Call log|- )/.test(line))
      .slice(0, 6);
    for (const line of detail) note(`     ${line}`);
    if (shownWindow)
      await still(shownWindow, `fail-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`);
    if (error instanceof Error && error.stack) {
      const at = error.stack.split("\n").find((line) => line.includes("zzStress1213"));
      if (at) note(`     ${at.trim()}`);
    }
    failures.push(`${name}: ${first}`);
    return false;
  }
}

/** What a person sees at a glance: the Check button, any notice and any problem line. */
async function seen(window: Page): Promise<string> {
  return window.evaluate(() => {
    const shown = (selector: string) =>
      Array.from(document.querySelectorAll(selector))
        .filter((each) => (each as HTMLElement).offsetParent !== null)
        .map((each) => (each.textContent ?? "").trim().replace(/\s+/g, " "))
        .filter(Boolean);
    const button = shown('[data-testid="note-check-place"] [data-testid="note-check"]')[0] ?? "-";
    const notices = shown('[data-testid="error-notice"]');
    const problems = shown('[data-testid$="-problem"], [role="alert"]').slice(0, 3);
    return `button="${button}" notices=${JSON.stringify(notices)} problems=${JSON.stringify(problems)}`;
  });
}

async function noErrorNotice(window: Page, part: string): Promise<void> {
  const notices = window.getByTestId("error-notice").filter({ visible: true });
  const count = await notices.count();
  if (count > 0) {
    const words = await notices.first().innerText();
    throw new Error(`${part}: an error notice is on screen: ${words.replace(/\s+/g, " ")}`);
  }
}

async function tally(scope: Locator): Promise<Record<string, number>> {
  return scope.getByTestId("claim-mark").evaluateAll((marks) => {
    const out: Record<string, number> = {};
    for (const mark of marks) {
      const check = mark.getAttribute("data-check") ?? "none";
      out[check] = (out[check] ?? 0) + 1;
    }
    return out;
  });
}

const sum = (counts: Record<string, number>) =>
  Object.values(counts).reduce((total, each) => total + each, 0);

/** Undo, then Redo, once, in the editor: logs what each press did and that Redo brings it all back. */
async function undoRedo(window: Page, part: string, editor: Locator): Promise<void> {
  const look = async () => ({
    text: await editor.innerText(),
    marks: JSON.stringify(await tally(frontMind(window))),
  });
  const before = await look();
  await editor.focus();
  await window.keyboard.press("ControlOrMeta+z");
  await sleep(1500);
  const undone = await look();
  await window.keyboard.press("ControlOrMeta+Shift+z");
  await sleep(1500);
  const redone = await look();
  note(
    `${part} undo: text ${undone.text === before.text ? "unchanged" : `changed (${before.text.length}→${undone.text.length} chars)`}, marks ${before.marks}→${undone.marks}`,
  );
  note(
    `${part} redo: text ${redone.text === before.text ? "as before undo" : `differs (${redone.text.length} chars)`}, marks ${redone.marks}`,
  );
  expect(redone.text, `${part}: Redo gives back the text`).toBe(before.text);
  expect(redone.marks, `${part}: Redo gives back the marks`).toBe(before.marks);
}

async function folderWith(window: Page, name: string, paths: readonly string[]): Promise<string> {
  const bridge = await coreOf(window);
  return bridge.evaluate(
    async (core, { folder, files }) => {
      const made = await core.createLibraryGroup({ name: folder, description: "" });
      await core.addDocuments([...files], { groupId: made.id });
      return made.id;
    },
    { folder: name, files: [...paths] },
  );
}

let readyWanted = 0;
async function documentsRead(window: Page, added: number, what: string): Promise<void> {
  readyWanted += added;
  const started = Date.now();
  const bridge = await coreOf(window);
  for (;;) {
    const docs = await bridge.evaluate(async (core) =>
      (await core.listDocuments()).map((each) => ({ name: each.name, status: each.status })),
    );
    const ready = docs.filter((each) => each.status === "ready").length;
    const failed = docs.filter((each) => /fail|error/i.test(String(each.status)));
    if (failed.length > 0) throw new Error(`${what}: not read: ${JSON.stringify(failed)}`);
    if (ready >= readyWanted) break;
    if (Date.now() - started > READ_WAIT)
      throw new Error(`${what}: ${ready} of ${readyWanted} Documents read after 15 min`);
    await sleep(1000);
  }
  note(`${what}: ${added} Documents read in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

async function openNoteIn(window: Page, folder: string, mindId: string): Promise<void> {
  await openFolderInAll(window, folder);
  const item = allItemByKey(window, `mind:${mindId}`);
  await expect(item).toBeVisible({ timeout: 20_000 });
  await pointAndClick(window, item.getByTestId("all-open"));
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

async function openDocumentIn(window: Page, folder: string, name: string): Promise<void> {
  await openFolderInAll(window, folder);
  const item = documentInAll(window, name).first();
  await expect(item).toBeVisible({ timeout: 20_000 });
  await pointAndClick(window, item.getByTestId("all-open"));
}

async function closeOverlays(window: Page): Promise<void> {
  for (let i = 0; i < 2; i += 1) await window.keyboard.press("Escape");
}

// ---------------------------------------------------------------------------------------------
// A whole-Note Check, watched as it runs.

interface SeenEntry {
  at: number;
  state: string;
  words: string;
  marks: number;
  done: number;
  stop: boolean;
}

async function installRecorder(window: Page): Promise<void> {
  await window.evaluate(() => {
    const scope = globalThis as unknown as {
      stressSeen?: SeenEntry[];
      stressTimer?: ReturnType<typeof setInterval>;
    };
    if (scope.stressTimer) clearInterval(scope.stressTimer);
    const entries: SeenEntry[] = [];
    scope.stressSeen = entries;
    const read = () => {
      const button = document.querySelector(
        '[data-testid="note-check-place"] [data-testid="note-check"]',
      );
      const pane = document.querySelector(
        '[data-testid="tab-group"][data-focused] [data-testid="mind-pane"]',
      );
      const marks = pane ? Array.from(pane.querySelectorAll('[data-testid="claim-mark"]')) : [];
      return {
        state: button?.getAttribute("data-state") ?? "none",
        words: (button?.textContent ?? "").trim(),
        marks: marks.length,
        done: marks.filter((mark) => mark.getAttribute("data-check") !== "checking").length,
        stop: document.querySelector('[data-testid="note-check-stop"]') !== null,
      };
    };
    scope.stressTimer = setInterval(() => {
      const now = read();
      const last = entries.at(-1);
      if (
        !last ||
        last.state !== now.state ||
        last.words !== now.words ||
        last.marks !== now.marks ||
        last.done !== now.done ||
        last.stop !== now.stop
      )
        entries.push({ at: Date.now(), ...now });
    }, 200);
  });
}

const recorded = (window: Page) =>
  window.evaluate(() => (globalThis as unknown as { stressSeen?: SeenEntry[] }).stressSeen ?? []);

function progressPattern(): RegExp {
  const words = t("checkButton.checking", { done: "\u0001", total: "\u0002" });
  return new RegExp(escapeRegExp(words).replace("\u0001", "(\\d+)").replace("\u0002", "(\\d+)"));
}

interface CheckRun {
  seconds: number;
  firstMark: number | null;
  endState: string;
  endWords: string;
  progress: string[];
  totals: number[];
  maxQuiet: number;
  stopped: { done: number; total: number; state: string; words: string } | null;
}

async function noteState(window: Page, mindId: string) {
  const bridge = await coreOf(window);
  const [state] = await bridge.evaluate(
    (core, id) => core.checkStates([{ kind: "note", mindId: id }]),
    mindId,
  );
  return state ?? null;
}

async function watchCheck(
  window: Page,
  mindId: string,
  press: () => Promise<void>,
  { stopAt, timeout = CHECK_WAIT }: { stopAt?: number; timeout?: number } = {},
): Promise<CheckRun> {
  await installRecorder(window);
  await sleep(300);
  const baseline = (await recorded(window)).at(-1)?.done ?? 0;
  const started = Date.now();
  await press();
  let stopped: CheckRun["stopped"] = null;
  for (;;) {
    if (Date.now() - started > timeout)
      throw new Error(`the Check still ran after ${Math.round(timeout / 1000)}s`);
    const state = await noteState(window, mindId);
    const entries = await recorded(window);
    const last = entries.at(-1);
    const sawChecking = entries.some((each) => each.state === "checking");
    // The button's "N of M" counts the Note's sentences; the core's count grows as sentences are
    // handed out, so a third is judged on the button.
    const shown = last?.state === "checking" ? progressPattern().exec(last.words) : null;
    const shownDone = Number(shown?.[1] ?? 0);
    const shownTotal = Number(shown?.[2] ?? 0);
    if (stopAt !== undefined && shownTotal > 0 && shownDone >= Math.ceil(shownTotal * stopAt)) {
      await pointAndClick(window, window.getByTestId("note-check-stop").first());
      await expect(noteCheck(window)).not.toHaveAttribute("data-state", "checking", {
        timeout: 60_000,
      });
      await sleep(1000);
      note(
        `core count when Stop was pressed: ${JSON.stringify(state && { kind: state.kind, done: state.done, total: state.total })}`,
      );
      stopped = {
        done: shownDone,
        total: shownTotal,
        state: (await noteCheck(window).getAttribute("data-state")) ?? "none",
        words: (await noteCheck(window).innerText()).replace(/\s+/g, " "),
      };
      break;
    }
    const endedFresh =
      state?.kind === "checked" &&
      state.checkedAt !== null &&
      Date.parse(state.checkedAt) >= started - 1000;
    if (
      (sawChecking || endedFresh) &&
      last &&
      last.state !== "checking" &&
      state?.kind !== "checking"
    )
      break;
    await sleep(500);
  }
  const ended = Date.now();
  await sleep(600);
  const entries = (await recorded(window)).filter((each) => each.at >= started - 50);
  const first = entries.find((each) => each.done > baseline);
  const pattern = progressPattern();
  const progress: string[] = [];
  const totals = new Set<number>();
  let maxQuiet = 0;
  for (const [index, entry] of entries.entries()) {
    if (entry.state !== "checking") continue;
    if (!progress.includes(entry.words)) progress.push(entry.words);
    const total = pattern.exec(entry.words)?.[2];
    if (total) totals.add(Number(total));
    const next = entries[index + 1]?.at ?? ended;
    maxQuiet = Math.max(maxQuiet, next - entry.at);
  }
  return {
    seconds: (ended - started) / 1000,
    firstMark: first ? (first.at - started) / 1000 : null,
    endState: (await noteCheck(window).getAttribute("data-state")) ?? "none",
    endWords: (await noteCheck(window).innerText()).replace(/\s+/g, " "),
    progress,
    totals: [...totals],
    maxQuiet: maxQuiet / 1000,
    stopped,
  };
}

function logRun(label: string, run: CheckRun): void {
  const shownProgress =
    run.progress.length > 12
      ? [...run.progress.slice(0, 6), "…", ...run.progress.slice(-5)]
      : run.progress;
  note(
    `${label}: ${run.seconds.toFixed(1)}s to done, first mark at ${run.firstMark === null ? "never" : `${run.firstMark.toFixed(1)}s`}, ends ${run.endState} "${run.endWords}"`,
  );
  note(`${label}: progress words seen (${run.progress.length}): ${JSON.stringify(shownProgress)}`);
  note(
    `${label}: longest time Checking with nothing moving ${run.maxQuiet.toFixed(1)}s${run.maxQuiet >= 30 ? " (STALL)" : ""}`,
  );
}

/** The Note's Check as a person makes it when the button reads Check, or from the card's Check N new. */
async function pressCheckOrNew(window: Page): Promise<string> {
  const state = await noteCheck(window).getAttribute("data-state");
  if (state === "check") {
    await checkNote(window);
    return "the Check button";
  }
  await pointAndClick(window, noteCheck(window));
  const card = window.getByTestId("check-card");
  await expect(card).toBeVisible({ timeout: 10_000 });
  const again = card.getByTestId("check-card-again");
  await expect(again).toBeVisible({ timeout: 10_000 });
  await pointAndClick(window, again);
  return "the card's Check N new";
}

// ---------------------------------------------------------------------------------------------
// Workloads.

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
}

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  const next = seeded(seed);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = next() % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** 200 claims about the Kestrel Bay Documents: some each Document backs, some it contradicts, some in none, some the writer's own view. */
function bigNoteClaims(corpus: JourneyCorpus): { text: string; kind: Kind }[] {
  const zh = LANG === "zh-CN";
  const out: { text: string; kind: Kind }[] = [];
  const add = (kind: Kind, text: string) => out.push({ kind, text });
  const pages = Array.from({ length: 300 }, (_, i) => i + 1).filter((p) => p !== 148 && p !== 238);
  const pageAt = (i: number, a: number, b: number) => pages[(i * a + b) % pages.length] ?? 1;
  const facts = zh
    ? [
        corpus.pdfFactQuote,
        "因单坡道货车排队，68%的工作日早班延误发船。",
        "货运厢车在07:05至07:25集中进港并共用唯一坡道。",
        corpus.pdfCapitalQuote,
        "航道疏浚与护舷加固占全年资本支出的42%。",
        "冬季航线按11月至次年3月的精简时刻表运行，并配备常规引航值守。",
        "南泊位改造2026年预算为3,100,000。",
        "坡道维护2025年实际支出为280,000。",
        "坡道维护2026年预算为340,000。",
        "引航运行2025年实际支出为620,000。",
        "引航运行2026年预算为660,000。",
        "港口支出合计2025年实际为2,100,000。",
        "港口支出合计2026年预算为4,100,000。",
        "09:15隼湾班次三季度日均客流为295人。",
        "09:15隼湾班次工作日延误比例为14%。",
      ]
    : [
        corpus.pdfFactQuote,
        "The 07:40 crossing departed late on 68% of weekday mornings due to single-ramp van loading.",
        "Weekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.",
        corpus.pdfCapitalQuote,
        "Dredging and fender reinforcement accounted for 42% of annual capital spend.",
        "Winter sailings operate on the reduced November-to-March timetable with standard pilotage cover.",
        "The 2026 budget for the South Berth Upgrade is 3,100,000.",
        "Ramp Maintenance cost 280,000 in 2025.",
        "The 2026 budget for Ramp Maintenance is 340,000.",
        "Pilotage Operations cost 620,000 in 2025.",
        "The 2026 budget for Pilotage Operations is 660,000.",
        "Total harbour spend was 2,100,000 in 2025.",
        "The 2026 harbour budget totals 4,100,000.",
        "The 09:15 Kestrel Bay crossing carried 295 passengers on average in Q3.",
        "The 09:15 Kestrel Bay crossing departed late on 14% of weekdays.",
      ];
  for (const fact of facts) add("supported", fact);
  for (let i = 0; i < 55; i += 1) {
    const p = pageAt(i, 37, 0);
    add(
      "supported",
      zh
        ? `运行记录第${p}条：完成泊位净空与潮位计巡检。`
        : `Operational log entry ${p}: berth clearance and tide gauge inspection ok.`,
    );
  }
  for (let i = 0; i < 15; i += 1) {
    const p = pageAt(i, 53, 5);
    add(
      "supported",
      zh
        ? `值班团队对第${p}周期航标灯和坡道进行维护。`
        : `Watch teams verified navigation lights and quay gangways for period ${p}.`,
    );
  }
  const wrong = zh
    ? [
        "隼湾07:40早班渡轮在2026年第三季度日均载客512人。",
        "隼湾07:40早班渡轮在2026年第三季度日均载客380人。",
        "隼湾07:40早班渡轮在2026年第三季度日均载客450人。",
        "因单坡道货车排队，48%的工作日早班延误发船。",
        "因单坡道货车排队，86%的工作日早班延误发船。",
        "因单坡道货车排队，58%的工作日早班延误发船。",
        "货运厢车在06:05至06:25集中进港并共用唯一坡道。",
        "货运厢车在07:35至07:55集中进港并共用唯一坡道。",
        "南泊位改造工程总造价为410万英镑，已于10月18日验收。",
        "南泊位改造工程总造价为130万英镑，已于10月18日验收。",
        "南泊位改造工程总造价为310万英镑，已于9月18日验收。",
        "南泊位改造工程总造价为310万英镑，已于10月28日验收。",
        "航道疏浚与护舷加固占全年资本支出的24%。",
        "航道疏浚与护舷加固占全年资本支出的52%。",
        "冬季航线按12月至次年2月的精简时刻表运行，并配备常规引航值守。",
        "冬季航线按10月至次年4月的精简时刻表运行，并配备常规引航值守。",
        "南泊位改造2026年预算为2,100,000。",
        "南泊位改造2026年预算为1,300,000。",
        "坡道维护2025年实际支出为380,000。",
        "坡道维护2026年预算为430,000。",
        "引航运行2025年实际支出为520,000。",
        "引航运行2026年预算为760,000。",
        "港口支出合计2025年实际为2,400,000。",
        "港口支出合计2026年预算为4,600,000。",
        "09:15隼湾班次三季度日均客流为395人。",
        "09:15隼湾班次三季度日均客流为259人。",
        "09:15隼湾班次工作日延误比例为41%。",
      ]
    : [
        "The 07:40 crossing from Kestrel Bay carried 512 passengers on average in Q3 2026.",
        "The 07:40 crossing from Kestrel Bay carried 380 passengers on average in Q3 2026.",
        "The 07:40 crossing from Kestrel Bay carried 450 passengers on average in Q3 2026.",
        "The 07:40 crossing departed late on 48% of weekday mornings due to single-ramp van loading.",
        "The 07:40 crossing departed late on 86% of weekday mornings due to single-ramp van loading.",
        "The 07:40 crossing departed late on 58% of weekday mornings due to single-ramp van loading.",
        "Weekday freight vans arrive between 06:05 and 06:25 and share the sole ramp.",
        "Weekday freight vans arrive between 07:35 and 07:55 and share the sole ramp.",
        "The south berth upgrade cost £4.1 million and received final board sign-off on 18 October 2026.",
        "The south berth upgrade cost £1.3 million and received final board sign-off on 18 October 2026.",
        "The south berth upgrade cost £3.1 million and received final board sign-off on 18 September 2026.",
        "The south berth upgrade cost £3.1 million and received final board sign-off on 28 October 2026.",
        "Dredging and fender reinforcement accounted for 24% of annual capital spend.",
        "Dredging and fender reinforcement accounted for 52% of annual capital spend.",
        "Winter sailings operate on the reduced December-to-February timetable with standard pilotage cover.",
        "Winter sailings operate on the reduced October-to-April timetable with standard pilotage cover.",
        "The 2026 budget for the South Berth Upgrade is 2,100,000.",
        "The 2026 budget for the South Berth Upgrade is 1,300,000.",
        "Ramp Maintenance cost 380,000 in 2025.",
        "The 2026 budget for Ramp Maintenance is 430,000.",
        "Pilotage Operations cost 520,000 in 2025.",
        "The 2026 budget for Pilotage Operations is 760,000.",
        "Total harbour spend was 2,400,000 in 2025.",
        "The 2026 harbour budget totals 4,600,000.",
        "The 09:15 Kestrel Bay crossing carried 395 passengers on average in Q3.",
        "The 09:15 Kestrel Bay crossing carried 259 passengers on average in Q3.",
        "The 09:15 Kestrel Bay crossing departed late on 41% of weekdays.",
      ];
  for (const line of wrong) add("contradicted", line);
  for (let i = 0; i < 18; i += 1) {
    const p = pageAt(i, 61, 11);
    const chapter = Math.ceil(p / 10) + 3;
    add(
      "contradicted",
      zh
        ? `2026海港运营手册第${p}页属于第${chapter}章。`
        : `Page ${p} of the Harbour Operations Manual 2026 is in Chapter ${chapter}.`,
    );
  }
  add("notFound", corpus.unsupportedSentence);
  const places = zh
    ? [
        "鸥岛",
        "红崖码头",
        "滨草沙洲",
        "苍鹭码头",
        "梭鱼港",
        "盐沼港池",
        "科兰渡口",
        "荆棘湾",
        "韦克斯利栈桥",
      ]
    : [
        "Gull Island",
        "Redcliff Quay",
        "Marram Sands",
        "Heron Wharf",
        "Pike Harbour",
        "Saltmarsh Basin",
        "Corran Ferry Slip",
        "Bramble Cove",
        "Wexley Pier",
      ];
  const things = zh
    ? [
        "启用了氢燃料加注泊位",
        "安装了十二个电动汽车充电桩",
        "新聘了四名港口引航员",
        "停开了夜间渡轮",
        "增设了第二条旅客登船廊桥",
      ]
    : [
        "opened a hydrogen bunkering berth",
        "installed twelve electric car chargers",
        "hired four new harbour pilots",
        "closed its night ferry service",
        "added a second passenger gangway",
      ];
  let made = 0;
  for (const [p, place] of places.entries()) {
    for (const [h, thing] of things.entries()) {
      if (made === 44) break;
      const year = 2015 + ((p * 5 + h) % 9);
      add(
        "notFound",
        zh ? `${place}客运码头于${year}年${thing}。` : `The ${place} terminal ${thing} in ${year}.`,
      );
      made += 1;
    }
  }
  const topics = zh
    ? ["早班坡道排班", "引航值班表", "冬季时刻表", "泊位巡检周期", "资本支出计划"]
    : [
        "morning ramp schedule",
        "pilotage roster",
        "winter timetable",
        "berth inspection cycle",
        "capital plan",
      ];
  const whens = zh
    ? ["明年春季", "夏季高峰", "董事会会议", "冬季时刻表启用", "2027年预算编制"]
    : [
        "next spring",
        "the summer peak",
        "the board meeting",
        "the winter timetable",
        "the 2027 budget",
      ];
  for (const topic of topics) {
    for (const when of whens) {
      add(
        "ownView",
        zh
          ? `我们认为${topic}应在${when}之前重新评估。`
          : `We think the ${topic} deserves a fresh review before ${when}.`,
      );
    }
  }
  return shuffled(out, 1213);
}

function paragraphsOf(sentences: readonly string[], per: number): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (let i = 0; i < sentences.length; i += per)
    blocks.push({ text: sentences.slice(i, i + per).join(LANG === "zh-CN" ? "" : " ") });
  return blocks;
}

function referenceEntry(i: number): string {
  if (LANG === "zh-CN") {
    const names = [
      "王建国",
      "李晓梅",
      "张海峰",
      "刘志强",
      "陈静",
      "杨帆",
      "赵磊",
      "黄敏",
      "周涛",
      "吴丽",
    ];
    const fronts = ["潮汐", "季节性", "沿海", "运营", "区域", "长期"];
    const topics = [
      "渡轮需求",
      "泊位调度",
      "坡道拥堵",
      "引航人员配置",
      "港口资本规划",
      "旅客流量",
      "货运厢车排队",
      "港口韧性",
    ];
    const ends = ["研究", "分析", "实证研究", "模拟研究", "案例分析"];
    const journals = [
      "中国航海",
      "交通运输工程学报",
      "水运工程",
      "港口经济",
      "交通运输系统工程与信息",
    ];
    const second = i % 3 === 0 ? `, ${names[(i * 7 + 3) % names.length]}` : "";
    return `${names[i % names.length]}${second}. ${fronts[i % fronts.length]}${topics[(i * 3) % topics.length]}${ends[(i * 7) % ends.length]}[J]. ${journals[i % journals.length]}, ${1995 + ((i * 7) % 29)}, ${10 + (i % 40)}(${1 + (i % 4)}): ${100 + i * 3}-${112 + i * 3}.`;
  }
  const surnames = [
    "Abbott",
    "Bennett",
    "Carver",
    "Dalton",
    "Ellison",
    "Fairley",
    "Gorman",
    "Hadley",
    "Irwin",
    "Jessop",
    "Kendrick",
    "Lowther",
    "Marsh",
    "Norland",
    "Okafor",
    "Pryce",
    "Quill",
    "Rowan",
    "Sefton",
    "Thorne",
  ];
  const fronts = [
    "Tidal",
    "Seasonal",
    "Coastal",
    "Operational",
    "Comparative",
    "Regional",
    "Long-run",
    "Spatial",
  ];
  const topics = [
    "ferry demand",
    "berth scheduling",
    "ramp congestion",
    "pilotage staffing",
    "harbour capital planning",
    "passenger flows",
    "freight van queuing",
    "port resilience",
  ];
  const ends = [
    "in small island harbours",
    "under single-ramp constraints",
    "a case study",
    "evidence from northern Europe",
    "a simulation approach",
  ];
  const journals = [
    "Maritime Policy & Management",
    "Journal of Transport Geography",
    "Transport Reviews",
    "Ocean & Coastal Management",
    "Research in Transportation Economics",
    "Maritime Economics & Logistics",
  ];
  const initial = (n: number) => String.fromCharCode(65 + (n % 20));
  const second =
    i % 3 === 0 ? ` & ${surnames[(i * 7 + 3) % surnames.length]}, ${initial(i + 5)}.` : "";
  return `${surnames[i % surnames.length]}, ${initial(i)}.${second} (${1995 + ((i * 7) % 29)}). ${fronts[i % fronts.length]} ${topics[(i * 3) % topics.length]} ${ends[(i * 7) % ends.length]}. ${journals[i % journals.length]}, ${10 + (i % 40)}(${1 + (i % 4)}), ${100 + i * 3}–${112 + i * 3}.`;
}

function studyDocx(prose: readonly string[], entries: number): Buffer {
  const zh = LANG === "zh-CN";
  const paragraphs: { text: string; heading?: number }[] = [
    { text: zh ? "隼湾渡轮客流研究" : "Kestrel Bay ferry study", heading: 1 },
  ];
  for (let i = 0; i < prose.length; i += 5)
    paragraphs.push({ text: prose.slice(i, i + 5).join(zh ? "" : " ") });
  if (entries > 0) {
    paragraphs.push({ text: zh ? "参考文献" : "References", heading: 1 });
    for (let i = 0; i < entries; i += 1) paragraphs.push({ text: referenceEntry(i) });
  }
  return docxOf(paragraphs);
}

const SPLIT_VOCAB = [
  "harbour",
  "tide",
  "pilotage",
  "bunkering",
  "reefer",
  "stack",
  "crane",
  "rail",
  "fender",
  "dredging",
  "mooring",
  "bollard",
  "quay",
  "apron",
  "gantry",
  "lashing",
  "tally",
  "manifest",
  "customs",
  "bonded",
  "pallet",
  "forklift",
  "chassis",
  "gate",
  "truck",
  "queue",
  "weather",
  "swell",
  "fog",
  "visibility",
  "survey",
  "sounding",
  "channel",
  "buoy",
  "beacon",
  "tug",
  "line",
  "handler",
  "shift",
  "roster",
  "safety",
  "drill",
  "inspection",
  "ballast",
  "hatch",
  "cargo",
  "vessel",
  "draft",
  "anchorage",
  "pontoon",
  "slipway",
  "winch",
  "cable",
  "signal",
  "radar",
];

/** As tests/core/diverseCheckPassages.test.ts makes them (#4322). */
function splitFillers(from: number, n: number, salt: number): string[] {
  let state = 12345;
  const rnd = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
  return Array.from({ length: n }, (_, i) => {
    state = (salt * 1000 + from + i) * 7919 + 17;
    const sentences: string[] = [];
    for (let s = 0; s < 8; s += 1) {
      const words: string[] = [];
      for (let w = 0; w < 8; w += 1) words.push(SPLIT_VOCAB[rnd() % SPLIT_VOCAB.length] ?? "tide");
      const first = words[0] ?? "tide";
      words[0] = first.charAt(0).toUpperCase() + first.slice(1);
      sentences.push(`${words.join(" ")}.`);
    }
    return sentences.join(" ");
  });
}

/** The scanned Final Account of the #4357 case: before-phase 2, the figure read with "£2.4" unsure. */
function finalAccountLines(): string[] {
  return [
    "# Harbour Programme Review — Final Account",
    ...splitFillers(100, 2, 2),
    "Handover to the harbour master took place on schedule on 18 October 2026.",
    ...splitFillers(0, 4, 1),
    "The Berth 4 shore-power upgrade cost £2.4 million.",
    ...splitFillers(200, 6, 3),
  ];
}

async function programShim(bin: string): Promise<string> {
  if (!REAL) return installOwnAiDriverShim(bin);
  const shim = join(bin, "claude");
  await writeFile(shim, `#!/bin/sh\nexec "${REAL}" "$@"\n`);
  await chmod(shim, 0o755);
  return shim;
}

async function checkConfig(scenarioDir: string, config: Record<string, unknown> | null) {
  if (REAL) return;
  if (config === null) await rm(join(scenarioDir, "check.json"), { force: true });
  else await writeFile(join(scenarioDir, "check.json"), JSON.stringify(config));
}

// ---------------------------------------------------------------------------------------------
// A meeting heard line by line.

async function installSpeech(app: ElectronApplication): Promise<void> {
  await app.evaluate((_electron, rate) => {
    interface Sink {
      audio(source: "microphone" | "system", samples: Int16Array, at: number): void;
      state(source: "microphone" | "system", state: string): void;
    }
    const holder = globalThis as unknown as {
      incarnamindFakeAudio: {
        start(
          request: { systemAudio: boolean },
          sink: Sink,
        ): { setMicrophone(on: boolean): void; stop(): Promise<void> };
      };
      stress1213?: { say(sides: readonly string[]): number; system(): boolean };
    };
    const chunk = Math.round(rate / 5);
    const quiet = new Int16Array(chunk);
    const tone = (hz: number, from: number) => {
      const out = new Int16Array(chunk);
      for (let i = 0; i < chunk; i += 1)
        out[i] = Math.round(8000 * Math.sin((2 * Math.PI * hz * (from + i)) / rate));
      return out;
    };
    let sink: Sink | null = null;
    let system = false;
    let microphone = true;
    let now = Date.now();
    const push = (mic: Int16Array, sys: Int16Array) => {
      if (!sink) return;
      now += 200;
      if (microphone) sink.audio("microphone", mic, now);
      if (system) sink.audio("system", sys, now);
    };
    holder.stress1213 = {
      system: () => system,
      say(sides) {
        let said = 0;
        for (const side of sides) {
          for (let c = 0; c < 3; c += 1) {
            const sound = tone(side === "me" ? 440 : 660, c * chunk);
            push(side === "me" ? sound : quiet, side === "me" ? quiet : sound);
          }
          for (let c = 0; c < 4; c += 1) push(quiet, quiet);
          said += 1;
        }
        return said;
      },
    };
    holder.incarnamindFakeAudio.start = (request, given) => {
      sink = given;
      system = request.systemAudio;
      microphone = true;
      now = Date.now();
      given.state("microphone", "recording");
      if (request.systemAudio) given.state("system", "recording");
      return {
        setMicrophone(on: boolean) {
          microphone = on;
        },
        stop: async () => {
          if (sink === given) sink = null;
        },
      };
    };
  }, 16_000);
}

const normalized = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/^["“”'‘’\s]+|["“”'‘’.!?。！？\s]+$/gu, "")
    .toLowerCase();

// ---------------------------------------------------------------------------------------------

test.use({ trace: "off" });

test("stress pass 2026-12-13 on the integration branch", async () => {
  test.setTimeout(REAL ? 8 * 60 * MINUTE : 120 * MINUTE);
  mkdirSync(OUT, { recursive: true });
  note(
    `start: language ${LANG}, program ${REAL || "the repo's scripted stand-in"}, parts ${[...WANTED].join(",")}, out ${OUT}`,
  );
  const folders: string[] = [];
  const temp = async () => {
    const made = await createDataFolder();
    folders.push(made);
    return made;
  };
  const zh = LANG === "zh-CN";

  // -------------------------------------------------------------------------------------------
  // The User's own Claude Code: parts 1 to 5 and the export.
  const mainParts: Part[] = ["big-note", "one-sentence", "file-refs", "scanned", "long-meeting"];
  if (mainParts.some(wants)) {
    const dataDir = await temp();
    const sources = await temp();
    const bin = await temp();
    const scenarioDir = await temp();
    const claude = await programShim(bin);
    const transcript = longMeetingTranscript(60);
    const scanScript = join(sources, "scans.json");
    await writeFile(
      scanScript,
      JSON.stringify({
        pages: {
          "1": {
            lines: finalAccountLines().map((line) =>
              line.includes("£2.4") ? { text: line, unsure: ["£2.4"] } : line,
            ),
          },
        },
      }),
    );
    let services: ReferenceServices | null = await startReferenceServices({});
    const { app, window } = await launchApp(dataDir, {
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
      transcriber: { lines: transcript.me, theirLines: transcript.them },
      scans: scanScript,
      referenceLookup: services.url,
    });
    shownWindow = window;
    let bigNoteId: string | null = null;
    let bigFolderId: string | null = null;
    const bigFolder = zh ? "隼湾" : "Kestrel Bay";
    let claims: { text: string; kind: Kind }[] = [];
    try {
      await step("launch: connect the User's own Claude Code", async () => {
        await acceptPlainTextKeys(window);
        await dismissChatSetup(window);
        await setWindowSize(app, window, 1440, 900);
        await setLanguage(window, LANG);
        await connectOwnAiStandIn(window);
        await still(window, "00-launched");
      });

      if (wants("big-note") || wants("one-sentence") || wants("file-refs")) {
        await step("Kestrel Bay Folder: 300-page PDF, Word report, workbook", async () => {
          const dir = join(sources, "kestrel");
          await mkdir(dir, { recursive: true });
          const corpus: JourneyCorpus = await createJourneyCorpus(dir, LANG);
          claims = bigNoteClaims(corpus);
          const counts = claims.reduce<Record<string, number>>((all, each) => {
            all[each.kind] = (all[each.kind] ?? 0) + 1;
            return all;
          }, {});
          note(`big Note claims: ${claims.length} ${JSON.stringify(counts)}`);
          const id = await folderWith(window, bigFolder, [
            corpus.pdfPath,
            corpus.docxPath,
            corpus.xlsxPath,
          ]);
          bigFolderId = id;
          await documentsRead(window, 3, "Kestrel Bay Documents");
          bigNoteId = await writeNote(
            window,
            zh ? "隼湾评审笔记" : "Kestrel Bay review",
            paragraphsOf(
              claims.map((each) => each.text),
              4,
            ),
            { folderId: id },
          );
          note(
            `big Note ${bigNoteId}: ${claims.length} sentences in ${Math.ceil(claims.length / 4)} paragraphs`,
          );
        });
      }

      // -----------------------------------------------------------------------------------------
      if (wants("big-note") || wants("one-sentence")) {
        await step("part 1 big-note: one press checks 200 sentences", async () => {
          if (!bigNoteId) throw new Error("the big Note wasn't made");
          await closeOverlays(window);
          await openNoteIn(window, bigFolder, bigNoteId);
          const editor = frontMind(window).getByTestId("mind-editor");
          await expect(editor).toBeVisible();
          note(`before: ${await seen(window)}`);
          const run = await watchCheck(window, bigNoteId, () => checkNote(window));
          logRun("big-note run A", run);
          const marks = await tally(frontMind(window));
          note(
            `big-note run A marks (${sum(marks)} of ${claims.length}): ${JSON.stringify(marks)}`,
          );
          note(`big-note run A end: ${await seen(window)}`);
          await still(window, "01-big-note-checked");
          expect(run.endState, "the Check ends without failing").not.toBe("failed");
          expect(run.maxQuiet, "never Checking with nothing moving for 30 s").toBeLessThan(30);
          expect(sum(marks), "the checked sentences carry marks").toBeGreaterThan(0);
          if ((marks.checking ?? 0) > 0)
            throw new Error(`${marks.checking} marks still say checking after the run ended`);
          if (sum(marks) < claims.length)
            finding(
              `big-note: ${claims.length - sum(marks)} of ${claims.length} sentences have no mark after one Check`,
            );
          await undoRedo(window, "big-note", editor);
          await noErrorNotice(window, "big-note");
        });
      }

      if (wants("big-note")) {
        await step("part 1 big-note run B: Stop at a third, then Check the rest", async () => {
          if (!bigNoteId) throw new Error("the big Note wasn't made");
          const copyId = await writeNote(
            window,
            zh ? "隼湾评审笔记（停止）" : "Kestrel Bay review (Stop)",
            paragraphsOf(
              claims.map((each) => each.text),
              4,
            ),
            { folderId: bigFolderId },
          );
          await closeOverlays(window);
          await openNoteIn(window, bigFolder, copyId);
          await checkConfig(scenarioDir, { batchDelayMs: 1500 });
          const first = await watchCheck(window, copyId, () => checkNote(window), {
            stopAt: 1 / 3,
          });
          await checkConfig(scenarioDir, null);
          logRun("big-note run B before Stop", first);
          if (!first.stopped) throw new Error("the run ended before a third was done");
          note(
            `big-note run B: Stop pressed at ${first.stopped.done}/${first.stopped.total}; button then ${first.stopped.state} "${first.stopped.words}"`,
          );
          const afterStop = await tally(frontMind(window));
          const stateAfterStop = await noteState(window, copyId);
          note(
            `big-note run B after Stop: marks ${JSON.stringify(afterStop)}; core ${JSON.stringify(stateAfterStop)}`,
          );
          await still(window, "02-big-note-stopped");
          expect(first.stopped.state, "Stop ends the run").not.toBe("checking");
          let via = "";
          const second = await watchCheck(window, copyId, async () => {
            via = await pressCheckOrNew(window);
          });
          logRun(`big-note run B after Stop, checked again from ${via}`, second);
          const marks = await tally(frontMind(window));
          note(`big-note run B marks at the end (${sum(marks)}): ${JSON.stringify(marks)}`);
          await still(window, "03-big-note-rest-checked");
          const firstTotal = first.stopped.total;
          const secondTotal = Math.max(0, ...second.totals);
          note(
            `big-note run B: first run's count ${firstTotal}, second run's count ${secondTotal || "not shown"}, done before Stop ${first.stopped.done}`,
          );
          expect(second.endState).not.toBe("failed");
          expect(second.maxQuiet, "never Checking with nothing moving for 30 s").toBeLessThan(30);
          if (secondTotal > 0)
            expect(secondTotal, "only the sentences left are checked").toBeLessThan(firstTotal);
          else finding("big-note run B: the second run never showed a count of what it checks");
          await noErrorNotice(window, "big-note run B");
        });
      }

      // -----------------------------------------------------------------------------------------
      if (wants("one-sentence")) {
        await step("part 2 one-sentence: 20 sentences from their own card", async () => {
          if (!bigNoteId) throw new Error("the big Note wasn't made");
          await closeOverlays(window);
          await openNoteIn(window, bigFolder, bigNoteId);
          const editor = frontMind(window).getByTestId("mind-editor");
          // The marks a person sees: those needing a look; a Supported one stays quiet (#3358).
          const marks = frontMind(window).locator('[data-testid="claim-mark"]:not([data-quiet])');
          const count = await marks.count();
          note(`one-sentence: ${count} marks show on the page`);
          const card = window.getByTestId("claim-card").first();
          const actions = card.locator(
            '[data-testid="claim-check-now"], [data-testid="claim-check-again"], [data-testid="claim-search-all"]',
          );
          let checked = 0;
          let without = 0;
          const stuck: string[] = [];
          for (let i = 0; i < count && checked < 20; i += 1) {
            const mark = marks.nth(i);
            await mark.scrollIntoViewIfNeeded();
            await pointAndClick(window, mark);
            await expect(card).toBeVisible({ timeout: 10_000 });
            const action = actions.filter({ visible: true }).first();
            if ((await action.count()) === 0 || !(await action.isEnabled())) {
              without += 1;
              await closeOverlays(window);
              continue;
            }
            const which = (await action.getAttribute("data-testid")) ?? "";
            const label = (await action.innerText()).trim();
            const from = (await card.getAttribute("data-check")) ?? "";
            const words = (await card.innerText()).replace(/\s+/g, " ").slice(0, 90);
            const started = Date.now();
            await pointAndClick(window, action);
            let sawChecking = false;
            const deadline = started + ONE_WAIT;
            let result = "";
            for (;;) {
              const now =
                (await card.getAttribute("data-check", { timeout: 500 }).catch(() => null)) ??
                "(card shut)";
              const onMark =
                (await mark.getAttribute("data-check", { timeout: 500 }).catch(() => null)) ?? "";
              if (now === "checking" || onMark === "checking") sawChecking = true;
              else if (sawChecking || Date.now() - started > 8000) {
                result = now === "(card shut)" ? onMark : now;
                break;
              }
              if (Date.now() > deadline) {
                result = "checking";
                break;
              }
              await sleep(150);
            }
            const seconds = (Date.now() - started) / 1000;
            const reason = (
              await card
                .getByTestId("claim-reason")
                .innerText({ timeout: 500 })
                .catch(() => "")
            )
              .replace(/\s+/g, " ")
              .trim();
            checked += 1;
            note(
              `one-sentence ${checked}: "${words}" ${from} → ${which} "${label}" → ${result} in ${seconds.toFixed(1)}s${sawChecking ? "" : " (never showed checking)"}${reason ? `; reason: ${reason}` : ""}`,
            );
            if (result === "checking") stuck.push(words);
            if (result === "not-checked" || result === "failed")
              finding(`one-sentence: "${words}" ended ${result}: ${reason || "(no reason shown)"}`);
            if (checked === 1) await still(window, "04-one-sentence-first");
            await closeOverlays(window);
          }
          note(`one-sentence: ${checked} checked, ${without} marks offered no check of their own`);
          await still(window, "05-one-sentence-done");
          expect(stuck, "no one-sentence check stays checking").toEqual([]);
          expect(checked, "20 sentences were checked one by one").toBe(20);
          await undoRedo(window, "one-sentence", editor);
          await noErrorNotice(window, "one-sentence");
        });
      }

      // -----------------------------------------------------------------------------------------
      if (wants("file-refs")) {
        await step(
          "part 3 file-refs: Word files with 40, 120 and no reference entries",
          async () => {
            const dir = join(sources, "study");
            await mkdir(dir, { recursive: true });
            if (claims.length < 180 || !bigFolderId)
              throw new Error("the prose comes from the big Note's claims and Folder");
            // Each file has its own sentences: a file whose text another holds is a copy of it, and
            // a file's Check leaves its copies out (#80).
            const files = [
              { entries: 0, name: zh ? "渡轮研究-无参考文献" : "Ferry-Study-No-References" },
              { entries: 40, name: zh ? "渡轮研究-40条参考文献" : "Ferry-Study-40-References" },
              { entries: 120, name: zh ? "渡轮研究-120条参考文献" : "Ferry-Study-120-References" },
            ];
            const paths: string[] = [];
            for (const [i, file] of files.entries()) {
              const path = join(dir, `${file.name}.docx`);
              const prose = claims.slice(i * 60, i * 60 + 60).map((each) => each.text);
              await writeFile(path, studyDocx(prose, file.entries));
              paths.push(path);
            }
            const folderId = bigFolderId;
            await (await coreOf(window)).evaluate(
              (core, { files, groupId }) => core.addDocuments(files, { groupId }),
              { files: paths, groupId: folderId },
            );
            await documentsRead(window, 3, "the three Word files");
            const checkLog = join(scenarioDir, "file-check-rounds.jsonl");
            await checkConfig(scenarioDir, { references: "all", logFile: checkLog });
            const rounds = async () =>
              (await readFile(checkLog, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
            try {
              for (const file of files) {
                await closeOverlays(window);
                await openDocumentIn(window, bigFolder, file.name);
                const check = window
                  .locator('[data-testid="file-check"]:visible')
                  .first()
                  .getByTestId("note-check");
                await expect(check).toBeVisible({ timeout: 30_000 });
                const started = Date.now();
                await pointAndClick(window, check);
                await expect(check).not.toHaveAttribute("data-state", /^(check|checking)$/, {
                  timeout: CHECK_WAIT,
                });
                const seconds = (Date.now() - started) / 1000;
                const card = window.getByTestId("file-check-card");
                if (!(await card.isVisible())) await pointAndClick(window, check);
                await expect(card).toBeVisible({ timeout: 10_000 });
                const state = await check.getAttribute("data-state");
                const leftOut = window.getByTestId("file-check-references-left-out");
                const leftOutWords = (await leftOut.isVisible())
                  ? (await leftOut.innerText()).trim()
                  : "(none)";
                const items = REAL ? "-" : String(await rounds());
                const marks = await tally(
                  window.locator('[data-testid="tab-group"][data-focused]'),
                );
                note(
                  `file-refs ${file.name}: ${seconds.toFixed(1)}s to ${state} "${(await check.innerText()).replace(/\s+/g, " ")}"; ${REAL ? "" : `stand-in rounds with sentences so far ${items}; `}count line: ${leftOutWords}; marks ${JSON.stringify(marks)}`,
                );
                note(
                  `file-refs ${file.name} card: ${(await card.innerText()).replace(/\s+/g, " ").slice(0, 300)}`,
                );
                await still(window, `06-file-refs-${file.entries}`);
                expect(state, `${file.name}: its Check finished`).not.toBe("failed");
                const line = window.getByTestId("references-line");
                if (file.entries === 0) {
                  expect(leftOutWords, "a file with no reference list has no count line").toBe(
                    "(none)",
                  );
                  expect(await line.isVisible(), "no references row without a list").toBe(false);
                  continue;
                }
                const wanted = t("references.leftOut", { count: file.entries });
                if (leftOutWords !== wanted)
                  finding(
                    `file-refs ${file.name}: count line reads "${leftOutWords}", the list has ${file.entries} entries ("${wanted}")`,
                  );
                expect(
                  leftOutWords,
                  "the card says how many reference entries are left out",
                ).toMatch(/\d/);
                await expect(line).toBeVisible();
                const press = line.getByTestId("references-check");
                await expect(press).toBeVisible();
                await expect(press).toBeEnabled();
                const sends = (
                  await line
                    .getByTestId("references-sends")
                    .innerText({ timeout: 2000 })
                    .catch(() => "")
                )
                  .replace(/\s+/g, " ")
                  .trim();
                const lookStarted = Date.now();
                await pointAndClick(window, press);
                const done = line.getByTestId("references-done");
                await expect(done).toBeVisible({ timeout: 5 * MINUTE });
                note(
                  `file-refs ${file.name}: the references row's own press ("${sends}") → "${(await done.innerText()).replace(/\s+/g, " ")}" in ${((Date.now() - lookStarted) / 1000).toFixed(1)}s`,
                );
                await still(window, `07-file-refs-${file.entries}-looked-up`);
              }
            } finally {
              await checkConfig(scenarioDir, null);
            }
            note("file-refs: a file's Check writes nothing in a Note, so no Undo or Redo to try");
            await noErrorNotice(window, "file-refs");
          },
        );
      }

      // -----------------------------------------------------------------------------------------
      if (wants("scanned")) {
        await step("part 4 scanned: the Final Account's unsure figure", async () => {
          const dir = join(sources, "berth4");
          await mkdir(dir, { recursive: true });
          const scan = join(dir, "Final-Account.pdf");
          await writeFile(
            scan,
            buildPdf([
              { scan: readFileSync(resolve(__dirname, "../tests/fixtures/scans/en-clean.jpg")) },
            ]),
          );
          const paths = [scan];
          for (let i = 1; i <= 3; i += 1) {
            const path = join(dir, `Estimate-${i}.md`);
            await writeFile(
              path,
              `# Cost Estimate ${i}\n\nThe Berth 4 shore-power upgrade cost £3.${i} million according to the 2025 estimate, and the estimate was approved.\n`,
            );
            paths.push(path);
          }
          const folder = zh ? "4号泊位工程" : "Berth 4 programme";
          const folderId = await folderWith(window, folder, paths);
          await documentsRead(window, 4, "the scanned Final Account and three Estimates");
          const target = "The Berth 4 shore-power upgrade cost £2.4 million.";
          const sentences = [
            "Handover to the harbour master took place on schedule on 18 October 2026.",
            target,
            "The 2025 estimate put the Berth 4 shore-power upgrade at £3.1 million.",
            "The Final Account was signed by the harbour programme board.",
            "We think the shore-power cabinets should be inspected again next spring.",
          ];
          const id = await writeNote(
            window,
            zh ? "4号泊位决算" : "Berth 4 final account",
            [{ text: sentences.join(" ") }],
            { folderId },
          );
          await closeOverlays(window);
          await openNoteIn(window, folder, id);
          // The stand-in cites the Final Account's own line for the figure, as a careful reader would.
          await checkConfig(scenarioDir, {
            truth: [{ match: "cost £2.4 million", verdict: "supported", sourceQuote: target }],
          });
          const run = await watchCheck(window, id, () => checkNote(window)).finally(() =>
            checkConfig(scenarioDir, null),
          );
          logRun("scanned", run);
          note(`scanned marks: ${JSON.stringify(await tally(frontMind(window)))}`);
          const line = frontMind(window)
            .locator("[data-claim-check]")
            .filter({ hasText: "£2.4" })
            .first();
          await expect(line).toBeVisible({ timeout: READ_WAIT });
          const claim = (await line.getAttribute("data-claim-check")) ?? "";
          const mark = frontMind(window).locator(
            `[data-testid="claim-mark"][data-claim="${claim}"]`,
          );
          await markShownFor(window, mark);
          await closeOverlays(window);
          await pointAndClick(window, mark);
          const card = window.getByTestId("claim-card").first();
          await expect(card).toBeVisible({ timeout: 10_000 });
          const result = (await mark.getAttribute("data-check")) ?? "";
          const words = (await card.innerText()).replace(/\s+/g, " ");
          await still(window, "08-scanned-card");
          note(`scanned: "${target}" → ${result}; card: ${words.slice(0, 600)}`);
          const passages = await card.getByTestId("claim-quote").count();
          note(
            `scanned: the card shows ${passages} Passage(s); "£2.4" appears ${words.split("£2.4").length - 1} time(s) on it`,
          );
          if (result !== "supported" && REAL)
            finding(`scanned: "${target}" is ${result}, the scanned Final Account states it`);
          // The line it is given, cited by its own handle, is in the Final Account; only its figure is
          // one the scan's reader was unsure of (#535).
          if (words.includes(t("claim.reason.no-evidence")))
            finding(
              `scanned: "${target}" reads "${t("claim.reason.no-evidence")}" (${zh ? "zh-CN" : "en"} still 08-scanned-card)`,
            );
          const target4 = { result };
          expect(target4.result, "the sentence's check finished").not.toBe("checking");
          await closeOverlays(window);
          await undoRedo(window, "scanned", frontMind(window).getByTestId("mind-editor"));
          await noErrorNotice(window, "scanned");
        });
      }

      // -----------------------------------------------------------------------------------------
      if (wants("long-meeting")) {
        await step("part 5 long-meeting: Write notes on a 60-minute Transcript", async () => {
          note(
            `long-meeting Transcript: ${transcript.lines.length} lines, ${transcript.words} words, facts at lines ${transcript.facts.map((f) => `${f.id}@${f.lineIndex}`).join(", ")}`,
          );
          await installSpeech(app);
          const bridge = await coreOf(window);
          await bridge.evaluate((core) =>
            core.updateSettings({ device: { meetingSystemAudio: true } }),
          );
          await closeOverlays(window);
          await recordMeeting(window);
          const meetingId = await bridge.evaluate(
            async (core) =>
              (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "",
          );
          const system = await app.evaluate(() =>
            (globalThis as unknown as { stress1213: { system(): boolean } }).stress1213.system(),
          );
          note(`long-meeting: recording ${meetingId}, computer sound ${system ? "on" : "off"}`);
          if (!system)
            throw new Error("the meeting records no computer sound: their lines can't be heard");
          const heard = async () =>
            bridge.evaluate(
              async (core, id) =>
                (await core.listMeetings()).find((m) => m.id === id)?.transcript?.lines ?? 0,
              meetingId,
            );
          const pushStarted = Date.now();
          const sides = transcript.lines.map((_, index) => (index % 2 === 0 ? "me" : "them"));
          for (let i = 0; i < sides.length; i += 4) {
            await app.evaluate(
              (_electron, batch) =>
                (
                  globalThis as unknown as { stress1213: { say(s: readonly string[]): number } }
                ).stress1213.say(batch),
              sides.slice(i, i + 4),
            );
            const pushed = Math.min(sides.length, i + 4);
            const waitUntil = Date.now() + 20_000;
            while (Date.now() < waitUntil && (await heard()) < pushed - 8) await sleep(100);
            if (i % 80 === 0) note(`long-meeting: ${pushed} lines said, ${await heard()} heard`);
          }
          note(
            `long-meeting: all ${sides.length} lines said in ${((Date.now() - pushStarted) / 1000).toFixed(1)}s, ${await heard()} heard while recording`,
          );
          await still(window, "09-long-meeting-recording");
          await stopMeeting(window);
          await transcriptSaved(window, 5 * MINUTE);
          const lines = await heard();
          note(`long-meeting: Transcript saved with ${lines} lines`);
          if (lines !== transcript.lines.length)
            finding(
              `long-meeting: the Transcript has ${lines} lines, ${transcript.lines.length} were said`,
            );
          const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
          const editor = frontMind(window).getByTestId("mind-editor");
          const write = window.getByTestId("meeting-write-notes");
          await expect(write).toBeVisible({ timeout: 60_000 });
          await expect(write).toHaveText(t("meetings.foot.writeNotes"));
          const before = await editor.innerText();
          const started = Date.now();
          await pointAndClick(window, write);
          let firstWords: number | null = null;
          let lastChange = Date.now();
          let lastText = before;
          const steps: string[] = [];
          const stopButton = noteAskBox(window).getByTestId("note-ask-stop");
          for (;;) {
            if (Date.now() - started > WRITE_WAIT)
              throw new Error("Write notes still ran after its wait");
            const text = await editor.innerText();
            if (text !== lastText) {
              lastText = text;
              lastChange = Date.now();
              if (firstWords === null && text.trim().length > before.trim().length)
                firstWords = (Date.now() - started) / 1000;
            }
            const live = await window
              .locator(
                '[data-testid="note-column-live"]:visible, [data-testid="note-ask-pill-text"]:visible, [data-testid="note-column-working"]:visible',
              )
              .allInnerTexts()
              .catch(() => [] as string[]);
            for (const each of live) {
              const words = each.replace(/\s+/g, " ").trim().slice(0, 120);
              if (words && !steps.includes(words)) steps.push(words);
            }
            const problem = window.getByTestId("meeting-foot-problem");
            if (await problem.isVisible())
              throw new Error(`Write notes failed: ${await problem.innerText()}`);
            const running = await stopButton.isVisible().catch(() => false);
            if (firstWords !== null && !running && Date.now() - lastChange > 4000) break;
            await sleep(500);
          }
          const doneSeconds = (lastChange - started) / 1000;
          const written = await editor.innerText();
          note(
            `long-meeting: first words at ${firstWords?.toFixed(1)}s, done at ${doneSeconds.toFixed(1)}s, ${written.length - before.length} characters written`,
          );
          note(
            `long-meeting: steps shown while working (${steps.length}): ${JSON.stringify(steps.slice(0, 20))}`,
          );
          const stored = async (): Promise<Y.Doc> => {
            const state = await bridge.evaluate(
              async (core, id) => Array.from((await core.openMind(id)).state),
              mindId,
            );
            const each = new Y.Doc();
            Y.applyUpdate(each, Uint8Array.from(state));
            return each;
          };
          const doc = await stored();
          const writtenStored = doc.getXmlFragment(MIND_CONTENT_FIELD).toString();
          const said = transcript.lines.map(normalized);
          const thirds = [0, 0, 0];
          let citations = 0;
          let unplaced = 0;
          eachCitation(doc.getXmlFragment(MIND_CONTENT_FIELD), (citation) => {
            citations += 1;
            const quote = typeof citation.quote === "string" ? normalized(citation.quote) : "";
            const at = quote
              ? said.findIndex((line) => line.includes(quote) || quote.includes(line))
              : -1;
            if (at < 0) unplaced += 1;
            else {
              const third = Math.min(2, Math.floor((at * 3) / said.length));
              thirds[third] = (thirds[third] ?? 0) + 1;
            }
          });
          doc.destroy();
          const facts = transcript.facts.map(
            (fact) =>
              `${fact.id}:${fact.keyPhrases.some((phrase) => written.toLowerCase().includes(phrase.toLowerCase())) ? "in the notes" : "missing"}`,
          );
          note(
            `long-meeting: ${citations} Citations; by third of the Transcript ${JSON.stringify(thirds)}, ${unplaced} not placed; last third cited: ${(thirds[2] ?? 0) > 0 ? "yes" : "no"}; planted facts ${facts.join(", ")}`,
          );
          await still(window, "10-long-meeting-notes");
          expect(firstWords, "Write notes wrote something").not.toBeNull();
          await editor.focus();
          await window.keyboard.press("ControlOrMeta+z");
          await sleep(2000);
          const undone = await editor.innerText();
          note(
            `long-meeting undo: ${undone === before ? "the whole write is gone in one press" : `${undone.length} characters left (${before.length} before the write)`}`,
          );
          await still(window, "11-long-meeting-undone");
          await window.keyboard.press("ControlOrMeta+Shift+z");
          await sleep(2000);
          const redone = await editor.innerText();
          const redoneDoc = await stored();
          const redoneStored = redoneDoc.getXmlFragment(MIND_CONTENT_FIELD).toString();
          redoneDoc.destroy();
          for (const [name, text] of [
            ["written", written],
            ["undone", undone],
            ["redone", redone],
          ] as const)
            await writeFile(join(OUT, `${LANG}-long-meeting-${name}.txt`), text);
          const writtenLines = written.split("\n");
          const redoneLines = redone.split("\n");
          const extra = redoneLines.filter((line) => !writtenLines.includes(line));
          const gone = writtenLines.filter((line) => !redoneLines.includes(line));
          note(
            `long-meeting redo: stored Note ${redoneStored === writtenStored ? "the same as written" : "differs from written"}; on screen ${redone === written ? "the same" : `${redone.length} characters (${written.length} written), lines only after Redo ${JSON.stringify(extra)}, lines gone ${JSON.stringify(gone)}`}`,
          );
          await editor.evaluate((element) => element.scrollIntoView({ block: "start" }));
          await still(window, "12-long-meeting-redone");
          if (redone !== written && redoneStored === writtenStored)
            finding(
              `long-meeting: after Undo then Redo of Write notes the editor shows lines the first write did not: ${JSON.stringify(extra)}`,
            );
          expect(undone, "one Undo takes the whole write back").toBe(before);
          expect(redoneStored, "Redo puts the notes back").toBe(writtenStored);
          await noErrorNotice(window, "long-meeting");
        });
      }

      // -----------------------------------------------------------------------------------------
      if (wants("big-note") || wants("one-sentence"))
        await step("export: the big Note's AI use statement counts match its marks", async () => {
          if (!bigNoteId) throw new Error("the big Note was not written");
          await closeOverlays(window);
          await openNoteIn(window, bigFolder, bigNoteId);
          const marks = await tally(frontMind(window));
          const more = await openExportMore(window);
          const item = more.getByTestId("export-ai-use-statement");
          await expect(item).toBeVisible();
          note(`export: Export › More formats › "${(await item.innerText()).trim()}"`);
          await pointAndClick(window, item);
          const statement = window.getByTestId("mind-editor").filter({ visible: true });
          await expect(statement.locator("table").first()).toBeVisible({ timeout: 60_000 });
          await still(window, "12-ai-use-statement");
          const tables = await statement
            .locator("table")
            .evaluateAll((all) =>
              all.map((table) =>
                Array.from(table.querySelectorAll("tr")).map((row) =>
                  Array.from(row.querySelectorAll("th, td")).map(
                    (cell) => cell.textContent?.trim() ?? "",
                  ),
                ),
              ),
            );
          const countWord = t("aiStatement.sentences.column.count");
          const counts = tables.find((rows) => rows[0]?.at(-1) === countWord) ?? [];
          const byLabel: Record<string, number> = {};
          for (const row of counts.slice(1))
            byLabel[row[0] ?? ""] = Number((row.at(-1) ?? "0").replace(/[^\d]/g, ""));
          const label = (key: string) => t(RESULT_KEYS[key] ?? "aiStatement.sentences.supported");
          const listed = tables.find(
            (rows) => rows[0]?.[0] === t("aiStatement.sentences.column.sentence"),
          );
          note(
            `export: statement counts ${JSON.stringify(byLabel)}; sentences listed ${listed ? listed.length - 1 : "none"}`,
          );
          note(`export: marks in the Note ${JSON.stringify(marks)}`);
          const stated = {
            supported: byLabel[label("supported")] ?? 0,
            contradicted: byLabel[label("contradicted")] ?? 0,
            unsupported: (byLabel[label("notFound")] ?? 0) + (byLabel[label("unsupported")] ?? 0),
            "own-view": byLabel[label("ownView")] ?? 0,
            "not-checked": byLabel[label("notChecked")] ?? 0,
            "needs-recheck": byLabel[label("needsRecheck")] ?? 0,
          };
          const onScreen = {
            supported: marks.supported ?? 0,
            contradicted: marks.contradicted ?? 0,
            unsupported: marks.unsupported ?? 0,
            "own-view": marks["own-view"] ?? 0,
            "not-checked": marks["not-checked"] ?? 0,
            "needs-recheck": marks["needs-recheck"] ?? 0,
          };
          note(`export: statement ${JSON.stringify(stated)} vs marks ${JSON.stringify(onScreen)}`);
          expect(stated, "the AI use statement counts what the Note's marks show").toEqual(
            onScreen,
          );
          await noErrorNotice(window, "export");
        });
    } finally {
      note(`main launch ends: ${await seen(window).catch(() => "(window gone)")}`);
      const closing = Date.now();
      await app.close().catch(() => undefined);
      note(`main launch closed in ${((Date.now() - closing) / 1000).toFixed(1)}s`);
      await services?.close().catch(() => undefined);
      services = null;
    }
  }

  // -------------------------------------------------------------------------------------------
  if (wants("conversation-check")) {
    const dataDir = await temp();
    const sources = await temp();
    const bin = await temp();
    const hold = join(bin, "hold");
    const agy = await installAcpDryRunShim(bin, { INCARNAMIND_DRY_PROMPT_HOLD_FILE: hold });
    const { app, window } = await launchApp(dataDir, {
      extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
    });
    shownWindow = window;
    try {
      await step(
        "part 6 conversation-check: only Antigravity, the Check asks in the conversation",
        async () => {
          await acceptPlainTextKeys(window);
          await dismissChatSetup(window);
          await setWindowSize(app, window, 1440, 900);
          await setLanguage(window, LANG);
          const ferry = zh
            ? "隼湾07:40早班渡轮在2026年第三季度日均载客412人。"
            : "The 07:40 crossing from Kestrel Bay carried 412 passengers on average in Q3 2026.";
          const office = zh
            ? "港务办公室周一至周五09:00至17:00对外开放。"
            : "The harbour office is open from 09:00 to 17:00 on weekdays.";
          const doc = join(sources, "Harbour.md");
          await writeFile(doc, `# Harbour\n\n${ferry}\n\n${office}\n`);
          const folder = zh ? "隼湾" : "Kestrel Bay";
          const bridge = await coreOf(window);
          const folderId = await bridge.evaluate(
            async (core, { file, name }) => {
              const made = await core.createLibraryGroup({ name, description: "" });
              await core.addDocuments([file], { groupId: made.id });
              await core.setOwnAiProgram("antigravity", true);
              return made.id;
            },
            { file: doc, name: folder },
          );
          readyWanted = 0;
          await documentsRead(window, 1, "Harbour");
          const mindId = await writeNote(
            window,
            zh ? "港口笔记" : "Harbour notes",
            [{ text: ferry }, { text: office }],
            {
              folderId,
            },
          );
          const queuedId = await writeNote(
            window,
            zh ? "港口笔记（排队）" : "Harbour notes (queued)",
            [{ text: ferry }, { text: office }],
            { folderId },
          );
          await openNoteIn(window, folder, mindId);
          await installRecorder(window);

          await writeFile(hold, "");
          const started = Date.now();
          await checkNote(window);
          const request = t("checks.inConversation.request");
          await expect(window.getByText(request, { exact: true }).first()).toBeVisible({
            timeout: 30_000,
          });
          note(
            `conversation-check: the request "${request}" is in the Note's conversation after ${((Date.now() - started) / 1000).toFixed(1)}s`,
          );
          await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", {
            timeout: 30_000,
          });
          const stop = window.getByTestId("note-check-stop");
          await expect(stop).toBeVisible();
          note(
            `conversation-check: while it runs the button reads "${(await noteCheck(window).innerText()).replace(/\s+/g, " ")}" with Stop "${await stop.getAttribute("aria-label")}"`,
          );
          expect((await noteCheck(window).innerText()).trim()).toMatch(
            new RegExp(`^${escapeRegExp(t("checkButton.checking.uncounted"))}`),
          );
          await still(window, "13-conversation-check-running");
          await rm(hold, { force: true });
          await expect
            .poll(
              async () => {
                const state = await noteState(window, mindId);
                return state ? `${state.kind} ${state.done}/${state.total}` : "none";
              },
              { timeout: 2 * MINUTE },
            )
            .toBe("checked 2/2");
          note(
            `conversation-check: checked 2/2 after ${((Date.now() - started) / 1000).toFixed(1)}s; ${await seen(window)}`,
          );
          await still(window, "14-conversation-check-done");

          await closeOverlays(window);
          await openNoteIn(window, folder, queuedId);
          await writeFile(hold, "");
          const { box } = await askInNote(
            window,
            zh ? "北码头有氢燃料泊位吗？" : "Is there a hydrogen fuel berth at the north quay?",
          );
          await expect(box.getByTestId("note-ask-stop")).toBeVisible({ timeout: 30_000 });
          await expect(noteCheck(window)).toHaveAttribute("data-state", "check", {
            timeout: 30_000,
          });
          await checkNote(window);
          await expect(noteCheck(window)).toHaveText(t("checkButton.queued"));
          note(
            `conversation-check: Check pressed while a typed request runs reads "${t("checkButton.queued")}"`,
          );
          await still(window, "15-conversation-check-queued");
          await pointAndClick(window, window.getByTestId("note-check-stop"));
          await expect(noteCheck(window)).toHaveAttribute("data-state", "check");
          note(
            `conversation-check: Stop takes it out of the queue: "${(await noteCheck(window).innerText()).replace(/\s+/g, " ")}"`,
          );
          await rm(hold, { force: true });
          // The program may ask to run a command on the way: a person lets it, once.
          const allow = window.getByTestId("own-ask-option-allow-once");
          const ended = Date.now() + 2 * MINUTE;
          while ((await box.getByTestId("note-ask-stop").count()) > 0) {
            if (Date.now() > ended) throw new Error("the typed request still ran after 2 minutes");
            if (await allow.isVisible()) {
              note(
                `conversation-check: the program asked: "${(
                  await window
                    .getByTestId("own-ask-card")
                    .first()
                    .innerText()
                    .catch(() => "")
                )
                  .replace(/\s+/g, " ")
                  .slice(0, 160)}"; Allow once`,
              );
              await pointAndClick(window, allow);
            }
            await sleep(500);
          }
          await sleep(4000);
          const after = await noteState(window, queuedId);
          note(
            `conversation-check: once the typed request ends, the dropped Check stays dropped: ${JSON.stringify(after)}; button "${(await noteCheck(window).innerText()).replace(/\s+/g, " ")}"`,
          );
          expect(after?.kind).not.toBe("checking");
          expect(await noteCheck(window).getAttribute("data-state")).toBe("check");
          await noErrorNotice(window, "conversation-check");

          await openDocumentIn(window, folder, "Harbour");
          const fileCheck = window
            .locator('[data-testid="file-check"]:visible')
            .first()
            .getByTestId("note-check");
          await expect(fileCheck).toBeVisible({ timeout: 30_000 });
          note(
            `conversation-check: the file's Check reads "${(await fileCheck.innerText()).replace(/\s+/g, " ")}" (${await fileCheck.getAttribute("data-state")})`,
          );
          if (await fileCheck.isEnabled()) await pointAndClick(window, fileCheck);
          const between = (key: MessageKey) => {
            const words = t(key, { agent: "\u0001", names: "\u0002" });
            return words.slice(words.indexOf("\u0001") + 1, words.indexOf("\u0002"));
          };
          const line = window
            .getByText(between("checks.file.conversationOnly.none"))
            .or(window.getByText(between("checks.file.conversationOnly")))
            .first();
          await expect(line).toBeVisible({ timeout: 30_000 });
          note(
            `conversation-check: the file's Check says "${(await line.innerText()).replace(/\s+/g, " ")}"`,
          );
          await still(window, "16-conversation-check-file");
          note(
            "conversation-check: Undo and Redo: the check wrote marks only; tried on the Note above via the big-note part",
          );
          await noErrorNotice(window, "conversation-check file");
        },
      );
    } finally {
      await rm(hold, { force: true });
      const closing = Date.now();
      await app.close().catch(() => undefined);
      note(`Antigravity launch closed in ${((Date.now() - closing) / 1000).toFixed(1)}s`);
    }
  }

  // -------------------------------------------------------------------------------------------
  if (wants("bare-name")) {
    if (REAL)
      note("part 7 bare-name: runs only on the scripted stand-in; skipped with STRESS_CLAUDE");
    else {
      const dataDir = await temp();
      const sources = await temp();
      const home = await temp();
      const bin = await temp();
      const shim = join(bin, "claude");
      await writeFile(
        shim,
        `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
      );
      await chmod(shim, 0o755);
      await claudeCodeInHome(home);
      const modeFile = join(bin, "mode");
      await writeFile(modeFile, "check");
      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: shim,
        extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile },
      });
      shownWindow = window;
      try {
        await step("part 7 bare-name: a bare report_check, then the right one", async () => {
          await acceptPlainTextKeys(window);
          await dismissChatSetup(window);
          await setWindowSize(app, window, 1440, 900);
          await setLanguage(window, LANG);
          await connectOwnAiStandIn(window);
          const doc = join(sources, "Harbour.md");
          const lines = zh
            ? [
                "隼湾07:40早班渡轮在2026年第三季度日均载客412人。",
                "港务办公室周一至周五09:00至17:00对外开放。",
                "北码头去年新建了氢燃料泊位。",
              ]
            : [
                "The 07:40 crossing from Kestrel Bay carried 412 passengers on average in Q3 2026.",
                "The harbour office is open from 09:00 to 17:00 on weekdays.",
                "The north quay opened a hydrogen fuel berth last year.",
              ];
          await writeFile(doc, `# Harbour\n\n${lines[0]}\n\n${lines[1]}\n`);
          const folder = zh ? "隼湾" : "Kestrel Bay";
          const folderId = await folderWith(window, folder, [doc]);
          readyWanted = 0;
          await documentsRead(window, 1, "Harbour");
          const results: Record<string, number>[] = [];
          for (const mode of ["check", "check-bare"] as const) {
            await writeFile(modeFile, mode);
            const id = await writeNote(
              window,
              `${zh ? "港口笔记" : "Harbour notes"} (${mode})`,
              lines.map((text) => ({ text })),
              { folderId },
            );
            await closeOverlays(window);
            await openNoteIn(window, folder, id);
            const run = await watchCheck(window, id, () => checkNote(window), {
              timeout: 3 * MINUTE,
            });
            logRun(`bare-name ${mode}`, run);
            const marks = await tally(frontMind(window));
            results.push(marks);
            note(`bare-name ${mode}: marks ${JSON.stringify(marks)}; ${await seen(window)}`);
            await still(window, `17-bare-name-${mode}`);
            expect(run.endState, `${mode}: the Check doesn't fail`).not.toBe("failed");
            await expect(window.getByText(t("checkButton.failed"))).toHaveCount(0);
            await noErrorNotice(window, `bare-name ${mode}`);
          }
          expect(sum(results[0] ?? {}), "the plain run marks its sentences").toBeGreaterThan(0);
          expect(results[1], "a bare name first ends with the same marks").toEqual(results[0]);
          await undoRedo(window, "bare-name", frontMind(window).getByTestId("mind-editor"));
        });
      } finally {
        await app.close().catch(() => undefined);
      }
    }
  }

  for (const folder of folders) await removeDataFolder(folder).catch(() => undefined);
  note(`end: ${failures.length} failed, ${findings.length} findings`);
  for (const each of findings) note(`  finding: ${each}`);
  for (const each of failures) note(`  failed: ${each}`);
  expect(failures, failures.join("\n")).toEqual([]);
});
