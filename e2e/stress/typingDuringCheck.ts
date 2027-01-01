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

    await focusParagraph(window, "last");
    const rest = await typeAndMeasure(window, KEYS_TO_TYPE);

    await writeOwnAiScenario(scenarioDir, { mode: "check-slow", pageDelayMs: 60 }, longMindId);
    const checkStart = performance.now();
    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).toContainText("Checking…", { timeout: 20_000 });
    await focusParagraph(window, "last");
    const duringCheckSame = await typeAndMeasure(window, KEYS_TO_TYPE);
    await expect(noteCheck(window)).not.toContainText("Checking…", { timeout: 120_000 });
    const checkDurationMs = Math.round(performance.now() - checkStart);

    await openFromAllByKey(window, `mind:${longMind2Id}`);
    await expect(window.getByTestId("mind-editor").locator("p").first()).toBeVisible({
      timeout: 30_000,
    });
    await writeOwnAiScenario(scenarioDir, { mode: "check-slow", pageDelayMs: 60 }, longMind2Id);
    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).toContainText("Checking…", { timeout: 20_000 });
    await openFromAllByKey(window, `mind:${otherMindId}`);
    await expect(window.getByTestId("mind-editor").first()).toContainText("Short companion note", {
      timeout: 15_000,
    });
    await focusParagraph(window, "last");
    const duringCheckOther = await typeAndMeasure(window, KEYS_TO_TYPE);
    await openFromAllByKey(window, `mind:${longMind2Id}`);
    await expect(noteCheck(window)).not.toContainText("Checking…", { timeout: 120_000 });
    await openFromAllByKey(window, `mind:${longMindId}`);
    await expect(window.getByTestId("mind-editor").locator("p").first()).toBeVisible({
      timeout: 30_000,
    });

    const longReply = Array.from(
      { length: 24 },
      (_, i) =>
        `Draft addendum ${i + 1}: north quay dredging resumes on Monday morning with two vessels and standard lighting.`,
    ).join(" ");
    await writeOwnAiScenario(
      scenarioDir,
      {
        mode: "note-draft-stream",
        preDelayMs: 50,
        streamChunkChars: 35,
        streamIntervalMs: 30,
        blocks: [longReply, longReply, longReply],
        replyText: "Added the dredging addendum.",
      },
      longMindId,
    );
    const askInput = window.getByTestId("ask-note-input");
    await expect(askInput).toBeVisible({ timeout: 15_000 });
    await askInput.fill("Add the dredging addendum at the end of the note.");
    await focusParagraph(window, "first");
    await askInput.press("Enter");
    await expect(window.locator(".mind-streamed-draft").first()).toBeVisible({ timeout: 20_000 });
    await focusParagraph(window, "first");
    const duringAi = await typeAndMeasure(window, KEYS_TO_TYPE);
    await expect(window.getByTestId("ask-note-stop")).toHaveCount(0, { timeout: 30_000 });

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
