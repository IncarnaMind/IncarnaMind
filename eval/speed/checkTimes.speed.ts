/**
 * `INCARNAMIND_EVAL_SPEED_CHECK_TIMES=note,write,answer npm run eval:speed` (README.md › Where a
 * check's time goes): each kind of check timed from the User's action, on real models, in English
 * and Chinese, every request it made tied to its sentence (./checkTimes).
 *
 * - `note`: Check this Note on a Note of 10 sentences over an employment agreement (eval/repeats).
 * - `write`: the assistant writes 30 cited paragraphs into a new Note, scripted, and the first of
 *   them its check reads are checked before they land (src/core/answers/checks/written.ts).
 * - `answer`: an Answer of 30 cited sentences, scripted, judged once it ends (#2311).
 * - `asked`: the gating set's Questions (eval/retrieval), the `run`th of each language, answered
 *   by the model under test and judged once each ends, for how its check fares on its own Answers.
 *
 * The writing and the Answer are scripted, so only the checks' requests reach the model under test.
 * INCARNAMIND_EVAL_SPEED_THINKING ("summary" or "off") sets how every model thinks, which only an
 * Answer's batches feel; and
 * INCARNAMIND_EVAL_SPEED_LIBRARY=mixed adds the mixed sample set to the Library, so a search
 * ranks as many Passages as it would in a real one.
 * INCARNAMIND_EVAL_SPEED_ANSWER_SENTENCES (as `1,2,3`) has `answer` write Answers of so many
 * sentences instead, each run the set's next ones, so each is judged in one batch of that size; and
 * INCARNAMIND_EVAL_SPEED_BATCH_ROOM gives every batch that many output tokens instead of its own
 * limit, to measure what a whole reply takes. Neither is for a gate's arm of today's path.
 * INCARNAMIND_EVAL_SPEED_ANSWER_SET=room has `answer` write the short Answers of #2951's gate
 * (./checkRoomCases) instead, and INCARNAMIND_EVAL_SPEED_ROOM_ARMS (as `main,main,today`) checks
 * each of them once on each arm, the order turning from Answer to Answer: `main` gives each batch
 * the room main gave it, 300 tokens a sentence, and `today` the room it has. With
 * INCARNAMIND_EVAL_SPEED_JUDGE, the judge lists once which of the set's sentences their quotes
 * don't state (./unstated), into judged.json beside the report.
 * The 30 sentences are the second held-out set's (./writtenHeldOut), over its membership rules.
 * INCARNAMIND_EVAL_SPEED_DECISION=on has the decision model read first (#3118), through a relay on
 * this computer that counts its requests: the models under test must then run on OpenRouter, whose
 * key the decision model's host takes. A request the host refused or left unanswered voids the run.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, vi } from "vitest";
import type * as Y from "yjs";
import { type ChatModelChoice, type Core, MIND_CONTENT_FIELD } from "../../src/core";
import { BUILT_IN_RERANKING_MODEL } from "../../src/core/reranking/model";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { queryDatabase } from "../../tests/helpers/core";
import { connectToMind } from "../../tests/helpers/mindClient";
import { note, readMind, writeMind } from "../../tests/helpers/minds";
import { reports } from "../everyday/asking";
import { readConfig } from "../lib/config";
import { createWorkerEmbedder } from "../lib/embedder";
import type { EvalDocument } from "../lib/evaluationSet";
import { type Library, openLibrary } from "../lib/library";
import { createLog } from "../lib/log";
import { createWorkerCrossEncoder } from "../lib/rerank";
import { SETS, writeDocuments } from "../repeats/cases";
import {
  checkRecorder,
  checkTimesReport,
  type FlowTimes,
  firstVerdictMs,
  type Landed,
  repeatCounter,
  shownMark,
} from "./checkTimes";
import { decisionUsd } from "./decisionFirstScore";
import { DECIDER, OPENROUTER, startRelay } from "./decisionRelay";
import { env, list, modelsAsked, spentUsd } from "./settings";

const ROOT = resolve(__dirname, "../..");

/** What a run's report says of the decision model's host: its requests, their price, and whether the run is void. */
function decisionHostLines(host: Awaited<ReturnType<typeof startRelay>>): string[] {
  const refused = host.refused().length;
  return [
    `The decision host answered ${host.asked()} requests of ${host.inputTokens()} input tokens, $${decisionUsd(host.inputTokens()).toFixed(4)} at its listed price.`,
    refused > 0
      ? `**Void: ${refused} requests to the decision host were refused, failed or timed out.**`
      : "Every request to the decision host was answered.",
  ];
}
type Language = "en" | "zh-CN";

const noteOf = (...ids: string[]) =>
  ids.flatMap((id) => SETS.find((set) => set.id === id)?.sentences ?? []).slice(0, 10);

/** Ten sentences of a Note: what the agreement states, contradicts, partly states and doesn't. */
const NOTE_SENTENCES = {
  en: noteOf("en", "en-paraphrases"),
  "zh-CN": noteOf("zh", "zh-paraphrases"),
};
const NOTE: Record<Language, string[]> = {
  en: NOTE_SENTENCES.en.map((each) => each.text),
  "zh-CN": NOTE_SENTENCES["zh-CN"].map((each) => each.text),
};

/** Each sentence's mark as it lands in a Note, as the page shows it: a mark no longer checking. */
function watchNote(
  doc: Y.Doc,
  sentences: readonly string[],
  since: () => number,
  versions: ReadonlyMap<string, string>,
) {
  const landed: Landed[] = [];
  let firstMarkMs: number | null = null;
  const read = () => {
    for (const span of claimSpans(
      readMind({ blocks: doc.getXmlFragment(MIND_CONTENT_FIELD) }),
      null,
    )) {
      if (!span.check?.state) continue;
      firstMarkMs ??= since();
      const shown = shownMark(span.check, span.sentence.text, versions);
      if (shown.verdict === "checking") continue;
      const text = (span.check?.text ?? span.sentence.text).trim();
      const exact = sentences.indexOf(text);
      const index =
        exact >= 0
          ? exact
          : sentences.findIndex((sentence) => text.includes(sentence) || sentence.includes(text));
      if (index >= 0 && !landed.some((each) => each.sentence === index))
        landed.push({ sentence: index, ms: since(), ...shown });
    }
  };
  doc.on("update", read);
  return {
    landed,
    firstMarkMs: () => firstMarkMs,
    stop: () => doc.off("update", read),
  };
}

const seconds = (ms: number | null) => (ms === null ? "none" : `${(ms / 1000).toFixed(1)} s`);

/** Each Document's version, by id, which a mark's display reads to tell a stale verdict. */
const versionsOf = async (core: Core) =>
  new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));

async function noteFlow(
  core: Core,
  choice: ChatModelChoice,
  language: Language,
  recorder: ReturnType<typeof checkRecorder>,
  run: number,
) {
  const sentences = NOTE[language];
  const { id: mindId } = await core.createMind({ title: `Note check ${run}` });
  const client = await connectToMind(core, mindId);
  writeMind(
    client,
    sentences.map((sentence) => note(sentence)),
  );
  await client.settled();
  recorder.begin(sentences);
  const watch = watchNote(client.doc, sentences, recorder.since, await versionsOf(core));
  let earlyMs: number | null = null;
  const stopEarly = core.on("mindCheck.early", (event) => {
    if (event.mindId === mindId && event.sentences.length > 0) earlyMs ??= recorder.since();
  });
  let doneMs = 0;
  // Its end is taken when the check ends, not after a search asked during it.
  const checking = core
    .checkMind({
      requestId: `note-${run}-${Date.now()}`,
      mindId,
      mode: "all",
      model: choice,
    })
    .then(() => {
      doneMs = recorder.since();
    });
  const searchedDuring = await searchDuring(
    core,
    mindId,
    sentences[0] ?? "",
    watch,
    recorder,
    checking,
  );
  await checking;
  watch.stop();
  stopEarly();
  return {
    checkStartMs: watch.firstMarkMs() ?? doneMs,
    firstSignMs: earlyMs ?? watch.firstMarkMs() ?? doneMs,
    doneMs,
    landed: watch.landed,
    ...(searchedDuring && { searchedDuring }),
  };
}

/**
 * A search the User asks for while the Note is checked, when INCARNAMIND_EVAL_SPEED_SEARCH_DURING
 * says how many milliseconds after the claims are named: Cite…'s, which reranks as a model's
 * Answer without Tools does (an Answer's Tool searches don't rerank). Its time, asked to answered.
 */
async function searchDuring(
  core: Core,
  mindId: string,
  text: string,
  watch: ReturnType<typeof watchNote>,
  recorder: ReturnType<typeof checkRecorder>,
  checking: Promise<unknown>,
): Promise<{ atMs: number; ms: number } | null> {
  const after = env("SEARCH_DURING");
  if (after === null) return null;
  // A check that ends first, with no claim named or before the delay, has no search during it.
  let ended = false;
  checking.then(
    () => {
      ended = true;
    },
    () => {
      ended = true;
    },
  );
  await vi.waitFor(
    () => {
      if (!ended && watch.firstMarkMs() === null) throw new Error("The claims aren't named yet.");
    },
    { timeout: 60_000, interval: 20 },
  );
  if (!ended) await new Promise((resolve) => setTimeout(resolve, Number(after)));
  if (ended) return null;
  const atMs = recorder.since();
  await core.findPassages({ text, mindId, scope: null });
  return { atMs, ms: recorder.since() - atMs };
}

const wanted = list("CHECK_TIMES");
const timedChecks = wanted ? test : test.skip;

timedChecks("where a check's time goes, on each model and language", async () => {
  const log = createLog();
  const config = readConfig(ROOT);
  const models = modelsAsked();
  if (models.length === 0) throw new Error("Set INCARNAMIND_EVAL_SPEED_MODELS.");
  const flows = wanted ?? [];
  const languages = (list("LANGUAGES") ?? ["en", "zh-CN"]) as Language[];
  const runs = Number(env("RUNS") ?? "2");
  const stopUsd = Number(env("STOP_USD") ?? "3");
  const recorder = checkRecorder();
  const results: FlowTimes[] = [];
  let stopped: string | null = null;
  let spentBefore = 0;
  const decision = env("DECISION") === "on" ? await startRelay(OPENROUTER) : null;
  for (const language of languages) {
    const folder = await mkdtemp(join(tmpdir(), "incarnamind-check-times-"));
    const documents: EvalDocument[] = await writeDocuments(folder, {
      id: language === "en" ? "en" : "zh",
      language,
    });
    // The mixed sample set beside them, for searches that rank as many Passages as a real Library's.
    if (env("LIBRARY") === "mixed") documents.push(...(await reports()));
    const repeats = repeatCounter(createWorkerCrossEncoder(config.rerankOnCpu));
    const library: Library = await openLibrary({
      name: "check-times",
      embedder: createWorkerEmbedder(),
      modelCache: join(config.cacheDir, "models"),
      reranker: repeats.crossEncoder,
      documents,
      embeddings: false,
      keep: config.keepData,
      log,
      chatModels: recorder.chatModels,
      examples: join(ROOT, "resources", "examples"),
      ...(decision && { decisionOrigins: { openrouter: decision.url } }),
    });
    try {
      const { core, dataDir } = library;
      core.on(
        "consent.requested",
        (request) => void core.respondToConsent(request.requestId, true),
      );
      await core.updateSettings({ user: { language } });
      // A first run's Library, as the paired checks set has it: the example's Documents beside.
      await core.createExamples();
      await vi.waitFor(
        async () => {
          const all = await core.listDocuments();
          if (
            all.length <= library.documents.size ||
            all.some((each) => !["ready", "failed", "no-text"].includes(each.status))
          )
            throw new Error("The example's Documents are still being read.");
        },
        { timeout: 10 * 60_000, interval: 1000 },
      );
      matrix: for (const model of models) {
        const name = `${model.kind}/${model.modelId}`;
        const saved = await core.saveChatProvider(model);
        const choice: ChatModelChoice = { providerId: saved.id, modelId: model.modelId };
        if (decision) await core.updateSettings({ device: { checkDecisionModel: DECIDER } });
        for (const flow of flows) {
          if (flow !== "note") throw new Error(`Unsupported check-times flow: ${flow}`);
          for (let run = 1; run <= runs; run++) {
            const spent = await spentUsd(core);
            if (spentBefore + spent >= stopUsd) {
              stopped = `Stopped at $${(spentBefore + spent).toFixed(2)}, before ${name} · ${flow} · ${language} · ${run}.`;
              log(stopped);
              break matrix;
            }
            const load = loadavg()[0] ?? 0;
            const load15 = loadavg()[2] ?? 0;
            log(
              `${name} · ${flow} · ${language} · ${run}/${runs} · load ${load.toFixed(1)}, ${load15.toFixed(1)} over 15 minutes`,
            );
            const startedAt = new Date().toISOString();
            const hostAsked = decision?.asked() ?? 0;
            repeats.begin();
            const times = await noteFlow(core, choice, language, recorder, run);
            const reranks = queryDatabase<{ started_at: string; end_ms: number }>(
              dataDir,
              "SELECT started_at, end_ms FROM ai_timings WHERE kind = 'local' AND model_id = ? AND started_at >= ? ORDER BY started_at",
              [BUILT_IN_RERANKING_MODEL.name, startedAt],
            ).map((row) => ({
              startMs: Date.parse(row.started_at) - Date.parse(startedAt),
              ms: row.end_ms,
            }));
            const after = await spentUsd(core);
            const landed = [...times.landed].sort((a, b) => a.ms - b.ms);
            results.push({
              flow,
              model: name,
              language,
              run,
              load,
              load15,
              checkStartMs: times.checkStartMs,
              ...(times.firstSignMs !== undefined && { firstSignMs: times.firstSignMs }),
              firstMarkMs: landed[0]?.ms ?? null,
              firstVerdictMs: firstVerdictMs(landed),
              doneMs: times.doneMs,
              landed,
              requests: recorder.end(),
              reranks,
              rerankRepeats: repeats.end(),
              ...(times.searchedDuring && { searchedDuring: times.searchedDuring }),
              stated: NOTE_SENTENCES[language].map((each) => each.expected === "supported"),
              spentUsd: after - spent,
              ...(decision && { decisionRequests: decision.asked() - hostAsked }),
            });
            if (times.searchedDuring)
              log(
                `  a search asked at ${seconds(times.searchedDuring.atMs)} took ${seconds(times.searchedDuring.ms)}`,
              );
            log(
              `  first mark ${seconds(landed[0]?.ms ?? null)}, first verdict ${seconds(firstVerdictMs(landed))}, done ${(times.doneMs / 1000).toFixed(1)} s, ${landed.length} landed, $${(after - spent).toFixed(4)}`,
            );
          }
        }
      }
      spentBefore += await spentUsd(core);
    } finally {
      await library.close();
      await rm(folder, { recursive: true, force: true });
    }
    if (stopped) break;
  }
  const counts = new Map([["note", 10]]);
  const report = [
    "# Where a check's time goes",
    "",
    `${new Date().toISOString()} · ${runs} runs a flow, model and language · seconds from the User's action, medians. Spent $${spentBefore.toFixed(3)}.${stopped ? ` ${stopped}` : ""}`,
    "",
    checkTimesReport(results, counts),
    ...(decision ? ["", ...decisionHostLines(decision)] : []),
  ].join("\n");
  console.log(report);
  const out = join(
    config.resultsDir,
    `check-times-${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "report.md"), report);
  await writeFile(join(out, "report.json"), JSON.stringify(results, null, 2));
  log(`Report in ${out}`);
  await decision?.close();
});
