import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { Citation } from "../../src/core/api";
import { buildPdf } from "../../tests/helpers/pdf";
import { openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  dismissChatSetup,
  installKeyLatency,
  launchApp,
  noteCheck,
  pointAndClick,
  setWindowSize,
  takeKeyLatency,
} from "../app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiScenario } from "../ownAiStandIn";
import { citationsOf, documentsSettled } from "../upgrade/cited";
import { writeCorpus } from "../upgrade/corpus";
import { viaCore } from "../upgrade/layout";
import { CHECK_STATES, noteUpdate, type PlannedBlock, type Run } from "../upgrade/notes";
import { recordMetric } from "./helpers";

const SENTENCES = 500;
const KEYS_TO_TYPE = "The dredger returns on Monday morning ok";
const CORPUS_COUNT = 120;

interface KeyStats {
  count: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  totalMs: number;
  rendererMedianMs: number;
  rendererMaxMs: number;
  slowest?: { index: number; pressMs: number; waitMs: number; totalMs: number }[];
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
              id: `typing-check-${checksUsed}`,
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
  const perKey: { index: number; pressMs: number; waitMs: number; totalMs: number }[] = [];
  const totalStart = performance.now();
  let typedSoFar = "";
  let index = 0;
  for (const ch of text) {
    typedSoFar += ch;
    const expected = typedSoFar;
    const t0 = performance.now();
    await window.keyboard.press(ch === " " ? "Space" : ch);
    const t1 = performance.now();
    await window.evaluate(
      (want) =>
        new Promise<void>((resolve) => {
          const check = () => {
            const selNode = document.getSelection()?.anchorNode;
            const para = selNode instanceof Element ? selNode : (selNode?.parentElement ?? null);
            const found =
              para?.textContent?.includes(want) ||
              document.querySelector('[data-testid="mind-editor"]')?.textContent?.includes(want);
            if (found) {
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
    const t2 = performance.now();
    perKey.push({
      index,
      pressMs: Math.round((t1 - t0) * 10) / 10,
      waitMs: Math.round((t2 - t1) * 10) / 10,
      totalMs: Math.round((t2 - t0) * 10) / 10,
    });
    index += 1;
  }
  const totalMs = Math.round(performance.now() - totalStart);
  const renderer = await takeKeyLatency(window);
  const sorted = perKey.map((k) => k.totalMs).sort((a, b) => a - b);
  const slowest = [...perKey].sort((a, b) => b.totalMs - a.totalMs).slice(0, 5);
  return {
    count: perKey.length,
    medianMs: pct(sorted, 0.5),
    p95Ms: pct(sorted, 0.95),
    maxMs: pct(sorted, 1),
    totalMs,
    rendererMedianMs: Math.round(renderer.median * 10) / 10,
    rendererMaxMs: Math.round(renderer.max * 10) / 10,
    slowest,
  };
}

/**
 * Verifies per-key typing latency in a ~500-sentence Note with Citations at rest, during Check of
 * that Note, in another Note while Check runs, and while AI writes into that Note.
 */
export async function runTypingDuringCheckStress(dirs: {
  dataDir: string;
  sources: string;
  home: string;
  bin: string;
  scenarioDir: string;
}): Promise<void> {
  const { dataDir, sources, home, bin, scenarioDir } = dirs;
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
      const mind = await viaCore(window, (core, name) => core.createMind({ title: name }), title);
      const update = noteUpdate(noteBlocks);
      await viaCore(
        window,
        (core, args) => core.applyMindUpdate(args.id, new Uint8Array(args.bytes)),
        { id: mind.id, bytes: Array.from(update) },
      );
      return mind.id;
    };

    const longMindId = await createSeededNote("Large Survey Note", blocks);
    const longMind2Id = await createSeededNote("Large Survey Note 2", blocks);
    const otherMindId = await createSeededNote("Side Note", [
      { heading: "Side notes" },
      { runs: [{ text: "Short companion note for cross-note typing measurement." }] },
    ]);

    await openFromAllByKey(window, `mind:${longMindId}`);
    await expect(window.getByTestId("mind-editor").locator("p").first()).toBeVisible({
      timeout: 30_000,
    });

    await focusParagraph(window, "first");
    const rest = await typeAndMeasure(window, KEYS_TO_TYPE);

    const checkStart = performance.now();
    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", { timeout: 20_000 });
    await focusParagraph(window, "first");
    await app.evaluate(async () => {
      try {
        const getBuiltin = (
          process as unknown as {
            getBuiltinModule?: (name: string) => unknown;
          }
        ).getBuiltinModule;
        const perfHooks = getBuiltin?.("node:perf_hooks") as
          | typeof import("node:perf_hooks")
          | undefined;
        const inspector = getBuiltin?.("node:inspector/promises") as
          | typeof import("node:inspector/promises")
          | undefined;
        if (!perfHooks || !inspector) return;
        const g = globalThis as unknown as {
          __typingDiag?: {
            h: ReturnType<typeof perfHooks.monitorEventLoopDelay>;
            session: InstanceType<typeof inspector.Session>;
          };
        };
        const h = perfHooks.monitorEventLoopDelay({ resolution: 1 });
        h.enable();
        const session = new inspector.Session();
        session.connect();
        await session.post("Profiler.enable");
        await session.post("Profiler.start");
        g.__typingDiag = { h, session };
      } catch {
        // diagnostic unavailable
      }
    });
    await window.evaluate(() => {
      const w = window as unknown as {
        __longTasks?: { start: number; dur: number }[];
        __longTaskObs?: PerformanceObserver;
      };
      w.__longTasks = [];
      try {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            w.__longTasks?.push({
              start: Math.round(entry.startTime),
              dur: Math.round(entry.duration * 10) / 10,
            });
          }
        });
        obs.observe({ type: "longtask", buffered: false });
        w.__longTaskObs = obs;
      } catch {
        // longtask unsupported
      }
    });
    const duringCheckSame = await typeAndMeasure(window, KEYS_TO_TYPE);
    const mainDiag = await app.evaluate(async () => {
      const g = globalThis as unknown as {
        __typingDiag?: {
          h: { disable(): void; percentile(p: number): number; max: number };
          session: {
            post(method: string): Promise<{
              profile: {
                nodes: {
                  id: number;
                  callFrame: { functionName: string; url: string; lineNumber: number };
                  children?: number[];
                }[];
                samples?: number[];
                timeDeltas?: number[];
              };
            }>;
            disconnect(): void;
          };
        };
      };
      const d = g.__typingDiag;
      g.__typingDiag = undefined;
      if (!d) return null;
      d.h.disable();
      const { profile } = await d.session.post("Profiler.stop");
      d.session.disconnect();
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      const parentOf = new Map<number, number>();
      for (const n of profile.nodes) {
        for (const c of n.children ?? []) parentOf.set(c, n.id);
      }
      const selfUs = new Map<number, number>();
      const totalUs = new Map<number, number>();
      const samples = profile.samples ?? [];
      const deltas = profile.timeDeltas ?? [];
      for (let i = 0; i < samples.length; i++) {
        const id = samples[i];
        if (id === undefined) continue;
        const dt = deltas[i] ?? 0;
        selfUs.set(id, (selfUs.get(id) ?? 0) + dt);
        const seen = new Set<number>();
        let cur: number | undefined = id;
        while (cur !== undefined && !seen.has(cur)) {
          seen.add(cur);
          totalUs.set(cur, (totalUs.get(cur) ?? 0) + dt);
          cur = parentOf.get(cur);
        }
      }
      const label = (id: number) => {
        const f = byId.get(id)?.callFrame;
        if (!f) return "?";
        const file = f.url.split("/").slice(-2).join("/");
        return `${f.functionName || "(anon)"}@${file}:${f.lineNumber + 1}`;
      };
      const topSelf = [...selfUs.entries()]
        .filter(([id]) => !byId.get(id)?.callFrame.functionName.startsWith("("))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([id, us]) => `${Math.round(us / 100) / 10}ms ${label(id)}`);
      const topTotal = [...totalUs.entries()]
        .filter(([id]) => {
          const u = byId.get(id)?.callFrame.url ?? "";
          return u.includes("main") || u.includes("core") || u.includes("out/");
        })
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([id, us]) => `${Math.round(us / 100) / 10}ms ${label(id)}`);
      return {
        eldP50Ms: Math.round(d.h.percentile(50) / 1e5) / 10,
        eldP95Ms: Math.round(d.h.percentile(95) / 1e5) / 10,
        eldMaxMs: Math.round(d.h.max / 1e5) / 10,
        topSelf,
        topTotal,
      };
    });
    const rendererLongTasks = await window.evaluate(() => {
      const w = window as unknown as {
        __longTasks?: { start: number; dur: number }[];
        __longTaskObs?: PerformanceObserver;
      };
      w.__longTaskObs?.disconnect();
      return w.__longTasks ?? [];
    });
    if (duringCheckSame.maxMs > 180) {
      console.log(
        `DIAG duringCheckSame (${process.platform}): slowest=${JSON.stringify(duringCheckSame.slowest)} eld=${JSON.stringify({ p50: mainDiag?.eldP50Ms, p95: mainDiag?.eldP95Ms, max: mainDiag?.eldMaxMs })} rendererLongTasks=${JSON.stringify(rendererLongTasks)}`,
      );
      console.log(`DIAG main topSelf=${JSON.stringify(mainDiag?.topSelf)}`);
      console.log(`DIAG main topTotal=${JSON.stringify(mainDiag?.topTotal)}`);
    }
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 180_000 });
    const checkDurationMs = Math.round(performance.now() - checkStart);

    await openFromAllByKey(window, `mind:${longMind2Id}`);
    await expect(window.getByTestId("mind-editor").locator("p").first()).toBeVisible({
      timeout: 30_000,
    });
    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", { timeout: 20_000 });
    await openFromAllByKey(window, `mind:${otherMindId}`);
    await expect(window.getByTestId("mind-editor").first()).toContainText("Short companion note", {
      timeout: 15_000,
    });
    await focusParagraph(window, "first");
    const duringCheckOther = await typeAndMeasure(window, KEYS_TO_TYPE);
    await viaCore(window, (core, id) => core.stopOwnAiCheck(id), longMind2Id);
    await openFromAllByKey(window, `mind:${longMindId}`);
    await expect(window.getByTestId("mind-editor").locator("p").first()).toBeVisible({
      timeout: 30_000,
    });

    const longDraft = Array.from(
      { length: 120 },
      (_, i) =>
        `Draft update paragraph ${i + 1}: harbour lighting, dredging schedules, and berth inspections remain on track across all twelve quays.`,
    ).join("\n\n");
    await writeOwnAiScenario(scenarioDir, {
      mode: "gate-mid-write",
      draftText: longDraft,
      holdGate: 1,
      key: longMindId,
    });
    const askInput = window.getByTestId("note-ask-input");
    await expect(askInput).toBeVisible({ timeout: 15_000 });
    await askInput.fill("Add an executive update to this note");
    await askInput.press("Enter");
    await expect(window.getByTestId("note-ask-stop")).toBeVisible({ timeout: 20_000 });
    await focusParagraph(window, "first");
    const duringAi = await typeAndMeasure(window, KEYS_TO_TYPE);
    const stopBtn = window.getByTestId("note-ask-stop");
    if (await stopBtn.isVisible().catch(() => false)) await stopBtn.click().catch(() => undefined);

    recordMetric("typing-during-check", {
      platform: process.platform,
      rest,
      duringCheckSame,
      duringCheckOther,
      duringAi,
      checkDurationMs,
    });
    console.log(
      `Typing during Check (${process.platform}): rest=${rest.medianMs}/${rest.maxMs}ms, same=${duringCheckSame.medianMs}/${duringCheckSame.maxMs}ms, other=${duringCheckOther.medianMs}/${duringCheckOther.maxMs}ms, ai=${duringAi.medianMs}/${duringAi.maxMs}ms, check=${checkDurationMs}ms`,
    );

    // Hosted macOS VMs step their virtual display at 30 Hz (stress.yml); Linux enforces the strict 50/200 ms bar.
    const medianLimitMs = process.platform === "linux" ? 50 : 75;
    const maxLimitMs = process.platform === "linux" ? 200 : 280;
    for (const [label, stats] of [
      ["during Check (same Note)", duringCheckSame],
      ["during Check (other Note)", duringCheckOther],
      ["during AI writing", duringAi],
    ] as const) {
      expect(stats.medianMs, `${label} median`).toBeLessThanOrEqual(medianLimitMs);
      expect(stats.maxMs, `${label} max`).toBeLessThanOrEqual(maxLimitMs);
    }
  } finally {
    await app.close();
  }
}
