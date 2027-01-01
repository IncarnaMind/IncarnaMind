import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { Citation, CoreBridge } from "../src/core/api";
import { createFakeCalendars } from "../tests/helpers/fakeCalendars";
import { buildPdf } from "../tests/helpers/pdf";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  installKeyLatency,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  takeKeyLatency,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiScenario } from "./ownAiStandIn";
import { calendarsOf, launch, type Places, savedNotes } from "./stress/walkEngine";
import { makeLargeLibrary } from "./stress/walkLargeLibrary";
import { citationsOf, documentsSettled } from "./upgrade/cited";
import { writeCorpus } from "./upgrade/corpus";
import { viaCore } from "./upgrade/layout";
import { CHECK_STATES, noteUpdate, type PlannedBlock, type Run } from "./upgrade/notes";

/*
 * Measures per-key typing latency in a ~500-sentence Note with Citations under four conditions:
 * (a) at rest, (b) while a Check of that Note runs, (c) in another Note while that Check runs,
 * (d) while the AI writes into that Note. Also captures main-process CPU profile + event-loop
 * delay and renderer CPU profile + long tasks during (b) and (d), and splits large-Library
 * restart time into stopping, starting, and walk waiting.
 */

const SENTENCES = 500;
const KEYS_TO_TYPE = "The dredger returns on Monday morning ok"; // 40 keys
const CORPUS_COUNT = 120;

interface CpuProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  hitCount?: number;
  children?: number[];
}

interface CpuProfile {
  nodes: CpuProfileNode[];
  samples?: number[];
  timeDeltas?: number[];
}

interface KeyStats {
  count: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  totalMs: number;
  rendererMedianMs: number;
  rendererMaxMs: number;
}

function summarizeProfile(profile: CpuProfile) {
  const byId = new Map<number, CpuProfileNode>();
  const parent = new Map<number, number>();
  for (const node of profile.nodes) byId.set(node.id, node);
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parent.set(child, node.id);
  }
  const selfUs = new Map<string, { us: number; hits: number }>();
  const totalUs = new Map<string, { us: number; hits: number }>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  let sumUs = 0;
  const labelOf = (node: CpuProfileNode) => {
    const fn = node.callFrame.functionName || "(anonymous)";
    const url = (node.callFrame.url || "").replace(/^.*\/(out|src|node_modules)\//, "$1/");
    return `${fn} (${url}:${node.callFrame.lineNumber + 1})`;
  };
  for (let i = 0; i < samples.length; i += 1) {
    const id = samples[i];
    const dt = deltas[i] ?? 0;
    if (id === undefined) continue;
    sumUs += dt;
    const leaf = byId.get(id);
    if (!leaf) continue;
    const leafKey = labelOf(leaf);
    const curSelf = selfUs.get(leafKey) ?? { us: 0, hits: 0 };
    curSelf.us += dt;
    curSelf.hits += 1;
    selfUs.set(leafKey, curSelf);

    const seen = new Set<string>();
    let cur: number | undefined = id;
    while (cur !== undefined) {
      const node = byId.get(cur);
      if (!node) break;
      const key = labelOf(node);
      if (!seen.has(key)) {
        seen.add(key);
        const curTot = totalUs.get(key) ?? { us: 0, hits: 0 };
        curTot.us += dt;
        curTot.hits += 1;
        totalUs.set(key, curTot);
      }
      cur = parent.get(cur);
    }
  }
  const top = (m: Map<string, { us: number; hits: number }>, n: number) =>
    [...m.entries()]
      .sort((a, b) => b[1].us - a[1].us)
      .slice(0, n)
      .map(([fn, v]) => ({ fn, ms: Math.round(v.us / 100) / 10, hits: v.hits }));
  return {
    totalMs: Math.round(sumUs / 1000),
    sampleCount: samples.length,
    topSelf: top(selfUs, 25),
    topTotal: top(totalUs, 25),
  };
}

function buildLargeNoteBlocks(citations: readonly Citation[]): PlannedBlock[] {
  const blocks: PlannedBlock[] = [];
  let citeAt = 0;
  let checksUsed = 0;
  const sections = 10;
  const paragraphsPerSection = 5;
  const sentencesPerParagraph = SENTENCES / (sections * paragraphsPerSection);
  for (let s = 0; s < sections; s += 1) {
    blocks.push({ heading: `Section ${s + 1}: North quay survey` });
    for (let p = 0; p < paragraphsPerSection; p += 1) {
      const runs: Run[] = [];
      const paraIndex = s * paragraphsPerSection + p;
      for (let k = 0; k < sentencesPerParagraph; k += 1) {
        const sentenceNo = paraIndex * sentencesPerParagraph + k + 1;
        const text = `Sentence ${sentenceNo}: berth ${(sentenceNo % 8) + 1} logged ${120 + (sentenceNo % 45)} vessel calls in week ${(sentenceNo % 12) + 1} and verified the lighting budget.`;
        if (k === 2 && citeAt < Math.min(80, citations.length)) {
          const citation = citations[citeAt];
          citeAt += 1;
          if (citation) {
            runs.push({ text: `${citation.quote} ` }, { citation }, { text: " " });
            continue;
          }
        }
        if (k === 6 && paraIndex % 2 === 0 && checksUsed < 24) {
          const state = CHECK_STATES[checksUsed % CHECK_STATES.length] ?? "supported";
          const evidence = citations[checksUsed % citations.length] ?? null;
          runs.push({
            check: {
              id: `measure-check-${checksUsed}`,
              state,
              text: state === "supported" && evidence ? evidence.quote : text,
              evidence,
            },
          });
          runs.push({ text: " " });
          checksUsed += 1;
          continue;
        }
        runs.push({ text: `${text} ` });
      }
      blocks.push({ runs });
    }
  }
  return blocks;
}

function pct(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return Math.round((sorted[idx] ?? 0) * 10) / 10;
}

async function focusParagraph(window: Page, which: "first" | "last"): Promise<void> {
  const editor = window.getByTestId("mind-editor").first();
  await expect(editor).toBeVisible();
  const para = which === "first" ? editor.locator("p").first() : editor.locator("p").last();
  await para.scrollIntoViewIfNeeded();
  await para.click({ force: true });
  await window.keyboard.press("End");
  await window.keyboard.press("Enter");
}

async function typeAndMeasure(window: Page, text: string): Promise<KeyStats> {
  await installKeyLatency(window);
  await takeKeyLatency(window);

  const perKey: number[] = [];
  const totalStart = performance.now();
  let typedSoFar = "";
  for (const ch of text) {
    typedSoFar += ch;
    const expected = typedSoFar;
    const t0 = performance.now();
    await window.keyboard.press(ch === " " ? "Space" : ch);
    await window.evaluate(
      (want) =>
        new Promise<void>((resolve) => {
          const check = () => {
            const editorEl = document.querySelector('[data-testid="mind-editor"]');
            if (editorEl?.textContent?.includes(want)) {
              requestAnimationFrame(() => {
                const channel = new MessageChannel();
                channel.port1.onmessage = () => resolve();
                channel.port2.postMessage(0);
              });
              return;
            }
            requestAnimationFrame(check);
          };
          check();
        }),
      expected,
    );
    perKey.push(performance.now() - t0);
  }
  const totalMs = Math.round(performance.now() - totalStart);
  const renderer = await takeKeyLatency(window);
  const sorted = [...perKey].sort((a, b) => a - b);
  return {
    count: perKey.length,
    medianMs: pct(sorted, 0.5),
    p95Ms: pct(sorted, 0.95),
    maxMs: pct(sorted, 1),
    totalMs,
    rendererMedianMs: Math.round(renderer.median * 10) / 10,
    rendererMaxMs: Math.round(renderer.max * 10) / 10,
  };
}

async function startMainProfiling(app: ElectronApplication): Promise<void> {
  await app.evaluate(async () => {
    const getBuiltin = (
      process as unknown as {
        getBuiltinModule(id: string): unknown;
      }
    ).getBuiltinModule;
    const inspector = getBuiltin("node:inspector") as {
      Session: new () => {
        connect(): void;
        disconnect(): void;
        post(method: string, cb: (err: Error | null, res?: unknown) => void): void;
      };
    };
    const perfHooks = getBuiltin("node:perf_hooks") as {
      monitorEventLoopDelay(opts: { resolution: number }): {
        enable(): void;
        disable(): void;
        percentile(p: number): number;
        max: number;
        mean: number;
      };
    };
    const session = new inspector.Session();
    session.connect();
    const post = (method: string) =>
      new Promise<unknown>((resolve, reject) =>
        session.post(method, (err, res) => (err ? reject(err) : resolve(res))),
      );
    await post("Profiler.enable");
    await post("Profiler.start");
    const eld = perfHooks.monitorEventLoopDelay({ resolution: 10 });
    eld.enable();
    (globalThis as Record<string, unknown>).__perfSession = { session, post, eld };
  });
}

async function stopMainProfiling(app: ElectronApplication) {
  return app.evaluate(async () => {
    const holder = (globalThis as Record<string, unknown>).__perfSession as {
      session: { disconnect(): void };
      post(method: string): Promise<{ profile?: CpuProfile }>;
      eld: {
        disable(): void;
        percentile(p: number): number;
        max: number;
        mean: number;
      };
    };
    const res = await holder.post("Profiler.stop");
    holder.session.disconnect();
    holder.eld.disable();
    const eldSummary = {
      p50Ms: Math.round(holder.eld.percentile(50) / 1e5) / 10,
      p95Ms: Math.round(holder.eld.percentile(95) / 1e5) / 10,
      maxMs: Math.round(holder.eld.max / 1e5) / 10,
      meanMs: Math.round(holder.eld.mean / 1e5) / 10,
    };
    return { profile: res.profile as CpuProfile, eldSummary };
  });
}

let dataDir: string;
let sources: string;
let home: string;
let bin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, home, bin, scenarioDir]) await removeDataFolder(dir);
});

// protects=measures typing latency in a 500-sentence Note with Citations at rest, during Check, in another Note during Check, and during AI writing; fails_when=Check or AI writing stalls typing beyond the target.
test("measure typing latency in a 500-sentence Note: at rest, during Check, in another Note, and during AI writing", async () => {
  test.setTimeout(360_000);
  const corpusDir = join(sources, "corpus");
  await mkdir(corpusDir, { recursive: true });
  await writeFile(
    join(sources, "Costs.md"),
    "# Harbour costs\n\nA contingency of 4% is held for weather delays.\n\nThe harbour opens at six. The harbour closes at ten.\n",
  );
  await writeFile(
    join(sources, "Harbour guide.pdf"),
    buildPdf([
      { lines: ["The harbour opens at six.", "Pilots board at the outer buoy."] },
      { lines: ["The harbour closes at ten."] },
      { lines: ["The harbour master keeps the log."] },
    ]),
  );
  const corpus = await writeCorpus(corpusDir, { first: 10_000, count: CORPUS_COUNT, lines: 6 });

  const ownAi = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });

  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await connectOwnAiStandIn(window);

    await addDocuments(window, [join(sources, "Costs.md"), join(sources, "Harbour guide.pdf")]);
    for (let at = 0; at < corpus.length; at += 60) {
      await viaCore(
        window,
        (core, paths) => core.addDocuments(paths),
        corpus.slice(at, at + 60).map((f) => join(corpusDir, f.path)),
      );
    }
    const documents = await documentsSettled(window, CORPUS_COUNT + 2, 20);
    const citations = await citationsOf(window, corpus, documents, 80);
    const blocks = buildLargeNoteBlocks(citations);

    const createSeededNote = async (title: string, noteBlocks: readonly PlannedBlock[]) => {
      const update = Array.from(noteUpdate(noteBlocks));
      return viaCore(
        window,
        async (core, [name, bytes]) => {
          const mind = await core.createMind({ title: name });
          await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
          await core.saveCheckpoint(mind.id, "idle");
          await core.closeMind(mind.id);
          return mind.id;
        },
        [title, update] as const,
      );
    };

    const longNote1 = await createSeededNote("Long survey A", blocks);
    const longNote2 = await createSeededNote("Long survey B", blocks);
    const shortNote = await createSeededNote("Other note", [
      { heading: "Other note" },
      { runs: [{ text: "Short companion note." }] },
    ]);

    // (a) At rest on the 500-sentence Note.
    await openFromAllByKey(window, `mind:${longNote1}`);
    await focusParagraph(window, "first");
    const restStats = await typeAndMeasure(window, KEYS_TO_TYPE);
    console.log("MEASURE (a) at rest:", JSON.stringify(restStats));

    // (b) While a Check of the 500-sentence Note runs (+ main & renderer CPU profiles).
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("Profiler.enable");
    await window.evaluate(() => {
      const w = window as unknown as { __longTasks?: number[] };
      w.__longTasks = [];
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) w.__longTasks?.push(Math.round(entry.duration));
        }).observe({ type: "longtask", buffered: false });
      } catch {
        // ignore
      }
    });

    const checkStart = performance.now();
    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", { timeout: 20_000 });
    await focusParagraph(window, "first");
    const checkStateBeforeB = await noteCheck(window)
      .innerText()
      .catch(() => "");

    await startMainProfiling(app);
    await cdp.send("Profiler.start");
    const checkSameStats = await typeAndMeasure(window, KEYS_TO_TYPE);
    const rendererProf = (await cdp.send("Profiler.stop")) as { profile: CpuProfile };
    const mainProf = await stopMainProfiling(app);
    const checkStateAfterB = await noteCheck(window)
      .innerText()
      .catch(() => "");
    const checkRunningAfterB = (await window.getByTestId("note-check-stop").count()) > 0;
    const longTasks = await window.evaluate(
      () => (window as unknown as { __longTasks?: number[] }).__longTasks ?? [],
    );

    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 180_000 });
    const checkDurationMs = Math.round(performance.now() - checkStart);
    console.log("MEASURE (b) during Check (same Note):", JSON.stringify(checkSameStats));
    console.log(
      "MEASURE (b) Check state:",
      JSON.stringify({
        before: checkStateBeforeB,
        after: checkStateAfterB,
        stillRunningAfterTyping: checkRunningAfterB,
        checkDurationMs,
      }),
    );
    console.log("MEASURE (b) Main event-loop delay:", JSON.stringify(mainProf.eldSummary));
    console.log(
      "MEASURE (b) Main CPU profile:",
      JSON.stringify(summarizeProfile(mainProf.profile)),
    );
    console.log(
      "MEASURE (b) Renderer longtasks:",
      JSON.stringify({
        count: longTasks.length,
        maxMs: longTasks.length ? Math.max(...longTasks) : 0,
        tasks: longTasks.slice(0, 20),
      }),
    );
    console.log(
      "MEASURE (b) Renderer CPU profile:",
      JSON.stringify(summarizeProfile(rendererProf.profile)),
    );

    // (c) Typing in another Note while Check runs on Long survey B.
    await openFromAllByKey(window, `mind:${longNote2}`);
    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", { timeout: 20_000 });
    await openFromAllByKey(window, `mind:${shortNote}`);
    await focusParagraph(window, "first");
    await startMainProfiling(app);
    const checkOtherStats = await typeAndMeasure(window, KEYS_TO_TYPE);
    const mainProfC = await stopMainProfiling(app);
    console.log("MEASURE (c) during Check (other Note):", JSON.stringify(checkOtherStats));
    console.log("MEASURE (c) Main event-loop delay:", JSON.stringify(mainProfC.eldSummary));
    await viaCore(window, (core, id) => core.stopOwnAiCheck(id), longNote2);

    // (d) Typing in the 500-sentence Note while AI streams/writes into that Note.
    await openFromAllByKey(window, `mind:${longNote1}`);
    const longDraft = Array.from(
      { length: 120 },
      (_, i) =>
        `Draft update paragraph ${i + 1}: harbour lighting, dredging schedules, and berth inspections remain on track across all twelve quays.`,
    ).join("\n\n");
    await writeOwnAiScenario(scenarioDir, {
      mode: "gate-mid-write",
      draftText: longDraft,
      holdGate: 1,
      key: longNote1,
    });
    const askInput = window.getByTestId("note-ask-input");
    await expect(askInput).toBeVisible();
    await askInput.fill("Add an executive update to this note");
    await askInput.press("Enter");
    await expect(window.getByTestId("note-ask-stop")).toBeVisible({ timeout: 20_000 });
    await focusParagraph(window, "first");
    await startMainProfiling(app);
    const aiWriteStats = await typeAndMeasure(window, KEYS_TO_TYPE);
    const mainProfD = await stopMainProfiling(app);
    const aiStillRunning = await window
      .getByTestId("note-ask-stop")
      .isVisible()
      .catch(() => false);
    console.log(
      "MEASURE (d) during AI writing:",
      JSON.stringify({ ...aiWriteStats, aiStillRunningAfterTyping: aiStillRunning }),
    );
    console.log("MEASURE (d) Main event-loop delay:", JSON.stringify(mainProfD.eldSummary));
    console.log(
      "MEASURE (d) Main CPU profile:",
      JSON.stringify(summarizeProfile(mainProfD.profile)),
    );
    const stopBtn = window.getByTestId("note-ask-stop");
    if (await stopBtn.isVisible().catch(() => false)) await stopBtn.click().catch(() => undefined);
  } finally {
    await app.close();
  }
});

// protects=measures stopping, starting, and walk waiting time on a large Library; fails_when=restart breakdown cannot be collected.
test("measure restart split on large Library (Linux)", async () => {
  test.skip(process.platform !== "linux", "Step 5 restart split is for Linux");
  test.setTimeout(360_000);
  const out = await realpath(await createDataFolder());
  const linked = await realpath(await createDataFolder());
  const fakeCalendars = await createFakeCalendars(calendarsOf());
  const places: Places = {
    data: dataDir,
    sources,
    home,
    bin,
    script: scenarioDir,
    out,
    calendars: fakeCalendars.origin,
  };
  try {
    const counts = await makeLargeLibrary(places, linked, "en");
    console.log("MEASURE Step 5 built large Library:", JSON.stringify(counts));
    const splits: Record<string, number>[] = [];
    for (let round = 1; round <= 2; round += 1) {
      const tLaunchStart = Date.now();
      const { app, window } = await launch(places);
      const startMs = Date.now() - tLaunchStart;

      const tPostStart = Date.now();
      const mindIds = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMinds()).map((each) => each.id);
      });
      await savedNotes(window, mindIds);
      const postStartSavedNotesMs = Date.now() - tPostStart;

      // Mirror Walk.restart(): pre-quit savedNotes(all), then app.close(), then next launch.
      const tPreQuit = Date.now();
      await savedNotes(window);
      const preQuitSavedNotesMs = Date.now() - tPreQuit;

      const tStop = Date.now();
      await app.close();
      const stopMs = Date.now() - tStop;

      splits.push({
        round,
        startMs,
        stopMs,
        preQuitSavedNotesMs,
        postStartSavedNotesMs,
        totalLikeWalkMs: preQuitSavedNotesMs + stopMs + startMs,
      });
    }
    console.log("MEASURE Step 5 restart splits:", JSON.stringify(splits));
  } finally {
    await fakeCalendars.close();
    await removeDataFolder(out);
    await removeDataFolder(linked);
  }
});
