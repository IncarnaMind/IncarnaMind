/**
 * Headings in a file's Check vs a Note's Check (#4374, #3412):
 * - In a file, headings are lines like any other: the progress count, card counts, button, and
 *   margin marks all agree at the start, in the middle, and at the end for both own-AI and
 *   built-in checks, in English and Simplified Chinese. A heading reported or sorted as nothing
 *   to check gets no mark and is counted the way any other nothing-to-check line is counted.
 * - In a Note, headings stay out of the lines, counts, and marks everywhere.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { MIND_SETTINGS_FIELD } from "../../src/core/api";
import { readRecord } from "../../src/core/checkRecord/read";
import type { Language } from "../../src/core/language";
import { translate } from "../../src/shared/i18n";
import { readMindCheck, sentenceKey } from "../../src/shared/mindCheck";
import { readOpinionSentences } from "../../src/shared/opinions";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { createCanvasFiles } from "../../src/main/canvasFiles";
import { checkRows } from "../../src/renderer/src/editor/healthCounts";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { readNoteState } from "../../src/renderer/src/noteState";
import { itemCheckButtonView } from "../../src/renderer/src/viewer/fileCheckProblem";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkGenerate, checkingModel, checkReply, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { docxOf } from "../helpers/office";

type Locale = {
  lang: Language;
  sourceName: string;
  sourceBody: string;
  wordName: string;
  titleHeading: string;
  claimHeading: string;
  supportedBody: string;
  contradictedBody: string;
  quoteHeading: string;
  quoteSupported: string;
  quoteContradicted: string;
  saysContradicted: string;
};

const LOCALES: readonly Locale[] = [
  {
    lang: "en",
    sourceName: "Harbour-Audit-Source.md",
    sourceBody: [
      "# Harbour Audit Source",
      "",
      "The 07:40 crossing from Kestrel Bay carried 412 passengers on average in Q3 2026.",
      "Weekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.",
      "The south berth upgrade cost £3.1 million and received final board sign-off on 18 October 2026.",
    ].join("\n"),
    wordName: "Harbour-Briefing.docx",
    titleHeading: "Kestrel Bay ferry study",
    claimHeading:
      "The 07:40 crossing from Kestrel Bay carried 412 passengers on average in Q3 2026.",
    supportedBody: "Weekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.",
    contradictedBody: "The south berth upgrade cost £2.4 million.",
    quoteHeading:
      "The 07:40 crossing from Kestrel Bay carried 412 passengers on average in Q3 2026.",
    quoteSupported: "Weekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.",
    quoteContradicted:
      "The south berth upgrade cost £3.1 million and received final board sign-off on 18 October 2026.",
    saysContradicted: "The source puts the south berth upgrade at £3.1 million.",
  },
  {
    lang: "zh-CN",
    sourceName: "海港审计底稿.md",
    sourceBody: [
      "# 海港审计底稿",
      "",
      "隼湾07:40早班渡轮在2026年第三季度日均载客412人。",
      "货运厢车在07:05至07:25集中进港并共用唯一坡道。",
      "南泊位改造工程总造价为310万英镑，已于10月18日验收。",
    ].join("\n"),
    wordName: "海港简报.docx",
    titleHeading: "隼湾渡轮客流研究",
    claimHeading: "隼湾07:40早班渡轮在2026年第三季度日均载客412人。",
    supportedBody: "货运厢车在07:05至07:25集中进港并共用唯一坡道。",
    contradictedBody: "南泊位改造工程总造价为240万英镑。",
    quoteHeading: "隼湾07:40早班渡轮在2026年第三季度日均载客412人。",
    quoteSupported: "货运厢车在07:05至07:25集中进港并共用唯一坡道。",
    quoteContradicted: "南泊位改造工程总造价为310万英镑，已于10月18日验收。",
    saysContradicted: "底稿写明南泊位改造工程总造价为310万英镑。",
  },
];

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

interface CheckTask {
  task: string;
  sentences: { n: number; text: string }[];
}

interface ReportReply {
  marked: number;
  unreported: number[];
  next?: CheckTask;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function evalFileNow(
  core: Core,
  documentId: string,
  contentHash: string,
  folderId: string,
  language: Language,
) {
  const checkDoc = await core.readCheckDoc({ kind: "file", documentId, contentHash });
  if (!checkDoc) return null;
  const documents = await core.listDocuments();
  const view = evaluateFileCheck(checkDoc, {
    documents,
    keptCitationTexts: [],
    folderId,
    keptInside: null,
  });
  const button = itemCheckButtonView(
    {
      state: view.evaluation.state,
      wholeCheck: view.evaluation.wholeCheck,
      hasCheckDoc: true,
      referenceCount: view.references.length,
      running: null,
      asked: null,
      outcome: undefined,
      appRunning: false,
    },
    (key, params) => translate(language, key, params),
    language,
  );
  return { view, button };
}

async function citeIn(
  agent: Awaited<ReturnType<typeof connectLegacyAgent>>,
  sourceDocumentId: string,
  query: string,
  quote: string,
): Promise<string> {
  const searched = structured<{ passages: { passageId: string; documentId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query } }),
  );
  const matching = searched.passages.filter((each) => each.documentId === sourceDocumentId);
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: {
        citations: matching.map(({ passageId }) => ({ passageId, quote })),
      },
    }),
  );
  const found = citations.find((each) => each.cite !== null)?.cite;
  if (!found) throw new Error(`No Passage holds "${quote}".`);
  return found;
}

describe("headings in file Checks vs Notes (#4374)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  for (const locale of LOCALES) {
    // protects=in a Word file with a bare title heading and a claim-stating heading, own-AI Check agrees across progress, card counts, button and margin marks at start, middle and end (#4374); fails_when=headings are omitted from card counts, a nothing-to-check heading gets marked or counted as unchecked, or counts disagree at any stage
    test(`Word file own-AI Check: progress, card, button, and marks agree at start, middle, and end (${locale.lang})`, async () => {
      const stages: {
        start?: { progressDone: number; progressTotal: number; cardToCheck: number; marks: number };
        middle?: {
          progressDone: number;
          progressTotal: number;
          cardSupported: number;
          cardToCheck: number;
          marks: number;
        };
      } = {};

      let folderId = "";
      let sourceDocId = "";
      let wordDocId = "";
      let wordHash = "";
      let targetId = "";
      const progressEvents: { done: number; total: number }[] = [];

      const ownAi: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => true,
        status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
        run: async (request) => {
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          try {
            const first = structured<CheckTask>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: targetId },
              }),
            );
            // Start: all 4 lines (bare title heading, claim heading, 2 body paragraphs).
            const atStart = await evalFileNow(core, wordDocId, wordHash, folderId, locale.lang);
            const firstProg = progressEvents.at(-1);
            stages.start = {
              progressDone: firstProg?.done ?? -1,
              progressTotal: firstProg?.total ?? -1,
              cardToCheck: atStart?.view.evaluation.health.toCheck.length ?? -1,
              marks: atStart?.view.marks.length ?? -1,
            };

            const citeHeading = await citeIn(
              agent,
              sourceDocId,
              locale.claimHeading,
              locale.quoteHeading,
            );
            const citeSupported = await citeIn(
              agent,
              sourceDocId,
              locale.supportedBody,
              locale.quoteSupported,
            );
            const citeContradicted = await citeIn(
              agent,
              sourceDocId,
              locale.quoteContradicted,
              locale.quoteContradicted,
            );

            const verdictFor = (text: string) => {
              if (text === locale.titleHeading) return { verdict: "nothing to check" };
              if (text === locale.claimHeading)
                return { verdict: "supported", cites: [citeHeading] };
              if (text === locale.supportedBody)
                return { verdict: "supported", cites: [citeSupported] };
              return {
                verdict: "contradicted",
                cites: [citeContradicted],
                explanation: locale.saysContradicted,
              };
            };

            // Middle: report the first 2 lines (bare title heading "nothing to check" + claim heading "supported").
            const firstTwo = first.sentences.slice(0, 2);
            structured<ReportReply>(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: targetId,
                  task: first.task,
                  results: firstTwo.map((s) => ({ n: s.n, ...verdictFor(s.text) })),
                },
              }),
            );
            const atMiddle = await evalFileNow(core, wordDocId, wordHash, folderId, locale.lang);
            const midProg = progressEvents.at(-1);
            stages.middle = {
              progressDone: midProg?.done ?? -1,
              progressTotal: midProg?.total ?? -1,
              cardSupported: atMiddle?.view.evaluation.health.supported ?? -1,
              cardToCheck: atMiddle?.view.evaluation.health.toCheck.length ?? -1,
              marks: atMiddle?.view.marks.length ?? -1,
            };

            // Report remaining sentences across batches until finished.
            for (;;) {
              const batch = structured<CheckTask>(
                await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId: targetId },
                }),
              );
              if (batch.sentences.length === 0) break;
              structured<ReportReply>(
                await agent.callTool({
                  name: "report_check",
                  arguments: {
                    mindId: targetId,
                    task: batch.task,
                    results: batch.sentences.map((s) => ({ n: s.n, ...verdictFor(s.text) })),
                  },
                }),
              );
            }
            return { kind: "finished", reply: "Done." };
          } finally {
            await agent.close();
          }
        },
      };

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi },
        { modelSetUp: false },
      );
      const sources = await createSourceFolder();
      const sourcePath = await writeSourceFile(sources, locale.sourceName, locale.sourceBody);
      const wordPath = join(sources, locale.wordName);
      await writeFile(
        wordPath,
        docxOf([
          { text: locale.titleHeading, heading: 1 },
          { text: locale.claimHeading, heading: 2 },
          { text: locale.supportedBody },
          { text: locale.contradictedBody },
        ]),
      );
      const [sourceDoc, wordDoc] = await addAndProcess(core, [sourcePath, wordPath]);
      if (!sourceDoc || !wordDoc) throw new Error("Documents did not process");
      sourceDocId = sourceDoc.id;
      wordDocId = wordDoc.id;
      wordHash = wordDoc.contentHash;

      const folder = await core.createLibraryGroup({
        name: `Headings-${locale.lang}`,
        description: "",
      });
      folderId = folder.id;
      await core.assignDocumentGroup(sourceDoc.id, folder.id);
      await core.assignDocumentGroup(wordDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });

      const offProg = core.on("agents.ownCheckProgress", (ev) => {
        if (ev.mindId === targetId) progressEvents.push({ done: ev.done, total: ev.total });
      });
      const ended = new Promise<void>((resolve) => {
        const off = core.on("agents.ownCheck", (ev) => {
          if (ev.mindId === targetId) {
            off();
            resolve();
          }
        });
      });

      const started = await core.checkItem({
        item: { kind: "file", documentId: wordDoc.id, contentHash: wordDoc.contentHash },
      });
      expect(started.kind).toBe("own-ai");
      if (started.kind !== "own-ai") throw new Error("Expected own-ai start");
      targetId = started.targetId;
      await ended;
      offProg();

      // Start: 0 of 4 reported, 4 checkable in card (including both headings), 0 marks.
      expect(stages.start).toEqual({
        progressDone: 0,
        progressTotal: 4,
        cardToCheck: 4,
        marks: 0,
      });
      // Middle: 2 of 4 reported (bare title skipped + claim heading supported), 2 remaining, 1 mark.
      expect(stages.middle).toEqual({
        progressDone: 2,
        progressTotal: 4,
        cardSupported: 1,
        cardToCheck: 2,
        marks: 1,
      });

      // End: bare title skipped (no mark, not in toCheck); claim heading + 2 paragraphs counted and marked (3 total).
      const atEnd = await evalFileNow(
        core,
        wordDoc.id,
        wordDoc.contentHash,
        folder.id,
        locale.lang,
      );
      expect(atEnd).not.toBeNull();
      if (!atEnd) throw new Error("Missing final check doc");
      const { health, wholeCheck } = atEnd.view.evaluation;
      expect(wholeCheck).toBe(true);
      expect(health.supported).toBe(2);
      expect(health.contradicted).toHaveLength(1);
      expect(health.toCheck).toHaveLength(0);
      expect(atEnd.view.marks).toHaveLength(3);
      expect(atEnd.view.marks.some((m) => m.text === locale.titleHeading)).toBe(false);
      expect(
        atEnd.view.marks.some((m) => m.text === locale.claimHeading && m.state === "supported"),
      ).toBe(true);
      const rowTotal = checkRows(health).reduce((sum, each) => sum + each.places.length, 0);
      expect(rowTotal).toBe(atEnd.view.marks.length);
      expect(atEnd.button.kind).toBe("look");
      expect(atEnd.button.short).toBe("1");
    }, 60_000);

    // protects=in a Word file with a bare title heading and a claim-stating heading, built-in Check agrees across progress, card counts, button and margin marks at start, middle and end (#4374); fails_when=claim-stating heading is marked but uncounted, or bare title heading sorted "no" shows up as not checked yet
    test(`Word file built-in Check: progress, card, button, and marks agree at start, middle, and end (${locale.lang})`, async () => {
      const plans: Record<string, Plan> = {
        [locale.titleHeading]: { sort: "no" },
        [locale.claimHeading]: { verdict: "supported", quote: locale.quoteHeading },
        [locale.supportedBody]: { verdict: "supported", quote: locale.quoteSupported },
        [locale.contradictedBody]: {
          verdict: "contradicted",
          quote: locale.quoteContradicted,
          says: locale.saysContradicted,
        },
      };
      const base = checkingModel(plans, []);
      const releaseMiddle = deferred<void>();
      let middleSnap: {
        done: number;
        total: number;
        supported: number;
        checking: number;
        toCheck: number;
        marks: number;
      } | null = null;
      let startSnap: { marks: number; checking: number; toCheck: number } | null = null;
      let folderId = "";
      let wordDocId = "";
      let wordHash = "";
      let coreRef: Core | null = null;
      let streamCalls = 0;

      const origDoStream = base.doStream.bind(base);
      base.doStream = async (options) => {
        streamCalls += 1;
        if (streamCalls === 1 && coreRef) {
          const snap = await evalFileNow(coreRef, wordDocId, wordHash, folderId, locale.lang);
          if (snap) {
            startSnap = {
              marks: snap.view.marks.length,
              checking: snap.view.evaluation.health.checking.length,
              toCheck: snap.view.evaluation.health.toCheck.length,
            };
          }
        }
        // Hold later claims until we observe a real mid-run snapshot (1+ done, 1+ still checking).
        if (streamCalls >= 4) {
          await releaseMiddle.promise;
        }
        return origDoStream(options);
      };

      const { core } = await startAgentsCore(base, {}, { modelSetUp: true });
      coreRef = core;
      const sources = await createSourceFolder();
      const sourcePath = await writeSourceFile(sources, locale.sourceName, locale.sourceBody);
      const wordPath = join(sources, locale.wordName);
      await writeFile(
        wordPath,
        docxOf([
          { text: locale.titleHeading, heading: 1 },
          { text: locale.claimHeading, heading: 2 },
          { text: locale.supportedBody },
          { text: locale.contradictedBody },
        ]),
      );
      const [sourceDoc, wordDoc] = await addAndProcess(core, [sourcePath, wordPath]);
      if (!sourceDoc || !wordDoc) throw new Error("Documents did not process");
      wordDocId = wordDoc.id;
      wordHash = wordDoc.contentHash;
      const folder = await core.createLibraryGroup({
        name: `BuiltIn-${locale.lang}`,
        description: "",
      });
      folderId = folder.id;
      await core.assignDocumentGroup(sourceDoc.id, folder.id);
      await core.assignDocumentGroup(wordDoc.id, folder.id);

      const offChanged = core.on("checkDoc.changed", () => {
        if (middleSnap) return;
        void (async () => {
          const snap = await evalFileNow(
            core,
            wordDoc.id,
            wordDoc.contentHash,
            folder.id,
            locale.lang,
          );
          if (!snap) return;
          const done = snap.view.marks.filter((m) => m.state !== "checking").length;
          if (done >= 1 && done < snap.view.marks.length && !middleSnap) {
            middleSnap = {
              done,
              total: snap.view.marks.length,
              supported: snap.view.evaluation.health.supported,
              checking: snap.view.evaluation.health.checking.length,
              toCheck: snap.view.evaluation.health.toCheck.length,
              marks: snap.view.marks.length,
            };
            releaseMiddle.resolve();
          }
        })();
      });

      const started = await core.checkItem({
        item: { kind: "file", documentId: wordDoc.id, contentHash: wordDoc.contentHash },
      });
      releaseMiddle.resolve();
      offChanged();
      expect(started.kind).toBe("app");
      if (started.kind === "app") expect(started.result).toMatchObject({ kind: "checked" });

      // Start: 3 sorted claims checking (claim heading + 2 body paragraphs); bare title heading skipped (toCheck = 0).
      expect(startSnap).toEqual({ marks: 3, checking: 3, toCheck: 0 });
      // Middle: done matches settled verdicts, checking matches remaining, 0 toCheck, 3 marks total.
      expect(middleSnap).not.toBeNull();
      expect(middleSnap).toMatchObject({ total: 3, toCheck: 0, marks: 3 });
      if (middleSnap) {
        const snap = middleSnap as { done: number; supported: number; checking: number };
        expect(snap.done).toBeGreaterThanOrEqual(1);
        expect(snap.checking).toBeGreaterThanOrEqual(1);
        expect(snap.done + snap.checking).toBe(3);
      }

      // End: 2 supported (claim heading + supported body), 1 contradicted, 0 toCheck, 3 marks, button 1 needs a look.
      const atEnd = await evalFileNow(
        core,
        wordDoc.id,
        wordDoc.contentHash,
        folder.id,
        locale.lang,
      );
      expect(atEnd).not.toBeNull();
      if (!atEnd) throw new Error("Missing final check doc");
      const { health, wholeCheck } = atEnd.view.evaluation;
      expect(wholeCheck).toBe(true);
      expect(health.supported).toBe(2);
      expect(health.contradicted).toHaveLength(1);
      expect(health.toCheck).toHaveLength(0);
      expect(atEnd.view.marks).toHaveLength(3);
      expect(atEnd.view.marks.some((m) => m.text === locale.titleHeading)).toBe(false);
      expect(
        atEnd.view.marks.some((m) => m.text === locale.claimHeading && m.state === "supported"),
      ).toBe(true);
      const rowTotal = checkRows(health).reduce((sum, each) => sum + each.places.length, 0);
      expect(rowTotal).toBe(atEnd.view.marks.length);
      expect(atEnd.button.kind).toBe("look");
      expect(atEnd.button.short).toBe("1");
    }, 60_000);

    // protects=Note headings are checked by both routes and a plain heading is set aside
    test(`Note headings are checked under own-AI and built-in Check (${locale.lang})`, async () => {
      let noteId = "";
      let noteSourceDocId = "";
      let drawnSentences: string[] = [];

      const ownAi: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => true,
        status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
        run: async (request) => {
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          try {
            const drawn = structured<CheckTask>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: noteId },
              }),
            );
            drawnSentences = [];
            const citeHeading = await citeIn(
              agent,
              noteSourceDocId,
              locale.claimHeading,
              locale.quoteHeading,
            );
            const citeSupported = await citeIn(
              agent,
              noteSourceDocId,
              locale.supportedBody,
              locale.quoteSupported,
            );
            const citeContradicted = await citeIn(
              agent,
              noteSourceDocId,
              locale.quoteContradicted,
              locale.quoteContradicted,
            );
            let batch = drawn;
            for (;;) {
              if (batch.sentences.length === 0) break;
              drawnSentences.push(...batch.sentences.map((sentence) => sentence.text));
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: noteId,
                  task: batch.task,
                  results: batch.sentences.map((sentence) => ({
                    n: sentence.n,
                    ...(sentence.text === locale.titleHeading
                      ? { verdict: "nothing to check" }
                      : sentence.text === locale.claimHeading
                        ? { verdict: "supported", cites: [citeHeading] }
                        : sentence.text === locale.supportedBody
                          ? { verdict: "supported", cites: [citeSupported] }
                          : {
                              verdict: "contradicted",
                              cites: [citeContradicted],
                              explanation: locale.saysContradicted,
                            }),
                  })),
                },
              });
              batch = structured<CheckTask>(
                await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId: noteId },
                }),
              );
            }
            return { kind: "finished", reply: "Done." };
          } finally {
            await agent.close();
          }
        },
      };

      const plans: Record<string, Plan> = {
        [locale.titleHeading]: { sort: "no" },
        [locale.claimHeading]: { verdict: "supported", quote: locale.quoteHeading },
        [locale.supportedBody]: { verdict: "supported", quote: locale.quoteSupported },
        [locale.contradictedBody]: {
          verdict: "contradicted",
          quote: locale.quoteContradicted,
          says: locale.saysContradicted,
        },
      };
      const { core } = await startAgentsCore(
        checkingModel(plans, []),
        { ownAi },
        { modelSetUp: true },
      );
      const sources = await createSourceFolder();
      const sourcePath = await writeSourceFile(sources, locale.sourceName, locale.sourceBody);
      const [sourceDoc] = await addAndProcess(core, [sourcePath]);
      if (!sourceDoc) throw new Error("Missing source doc");
      noteSourceDocId = sourceDoc.id;

      const folder = await core.createLibraryGroup({
        name: `Note-${locale.lang}`,
        description: "",
      });
      await core.assignDocumentGroup(sourceDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });

      const mindOwn = await core.createMind({ title: `Own ${locale.lang}`, folderId: folder.id });
      noteId = mindOwn.id;
      const clientOwn = await connectToMind(core, mindOwn.id);
      writeMind(clientOwn, [
        heading(1, locale.titleHeading),
        heading(2, locale.claimHeading),
        note(locale.supportedBody),
        note(locale.contradictedBody),
      ]);
      await clientOwn.settled();

      const docs = await core.listDocuments();
      // Before check: Note counts only the 2 paragraphs, omitting both headings.
      const beforeOwn = readNoteState({
        doc: clientOwn.doc,
        cellFigures: [],
        footing: [],
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      expect(beforeOwn.health.toCheck).toHaveLength(2);

      const ended = new Promise<void>((resolve) => {
        const off = core.on("agents.ownCheck", (ev) => {
          if (ev.mindId === mindOwn.id) {
            off();
            resolve();
          }
        });
      });
      expect(await core.checkWithOwnAi(mindOwn.id)).toMatchObject({ kind: "started" });
      await ended;
      await clientOwn.settled();

      // The own AI receives both headings and both paragraphs.
      expect(drawnSentences).toEqual([
        locale.titleHeading,
        locale.claimHeading,
        locale.supportedBody,
        locale.contradictedBody,
      ]);
      const afterOwn = readNoteState({
        doc: clientOwn.doc,
        cellFigures: [],
        footing: [],
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      expect(afterOwn.health.supported).toBe(2);
      expect(afterOwn.health.contradicted).toHaveLength(1);
      expect(afterOwn.health.toCheck).toHaveLength(0);

      // The built-in check reaches the same headings.
      const mindBuiltIn = await core.createMind({
        title: `BuiltIn ${locale.lang}`,
        folderId: folder.id,
      });
      const clientBuiltIn = await connectToMind(core, mindBuiltIn.id);
      writeMind(clientBuiltIn, [
        heading(1, locale.titleHeading),
        heading(2, locale.claimHeading),
        note(locale.supportedBody),
        note(locale.contradictedBody),
      ]);
      await clientBuiltIn.settled();
      const builtInResult = await core.checkMind({
        mindId: mindBuiltIn.id,
        requestId: "req-note",
        mode: "all",
      });
      expect(builtInResult).toMatchObject({ kind: "checked", sentences: 3 });
      await clientBuiltIn.settled();
      const afterBuiltIn = readNoteState({
        doc: clientBuiltIn.doc,
        cellFigures: [],
        footing: [],
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      expect(afterBuiltIn.health.supported).toBe(2);
      expect(afterBuiltIn.health.contradicted).toHaveLength(1);
      expect(afterBuiltIn.health.toCheck).toHaveLength(0);
    }, 60_000);
  }

  // protects=per-cell workbook sheet titles (3-word EN, 4-char zh-CN, 1-word, and claim-stating) end Checked with identical counts on built-in and own-AI Checks (#4374); fails_when=a built-in Check leaves a sheet title not checked yet, built-in and own-AI disagree, or evaluateFileCheck drops workbook/verification
  test("per-cell workbooks: 3-word, 4-char Chinese, 1-word, and claim-stating sheet titles end identically on built-in and own-AI", async () => {
    const ROW_LABEL = "Office rent";
    const SKIP_NOTE = "Regional finance team";
    const RENT_2026 = `${ROW_LABEL} — 2026: 14000`;
    const RENT_2027 = `${ROW_LABEL} — 2027: 14000`;
    const SALARIES_2026 = "Salaries — 2026: 41500";
    const SALARIES_2027 = "Salaries — 2027: 43000";
    const NOTE_2026 = `Prepared by — 2026: ${SKIP_NOTE}`;
    const CLAIM_SHEET = "Rent is 14,000 a year.";

    const makeBook = (sheet: string) => {
      const b = new WorkbookBuilder();
      b.sheet(sheet)
        .text("A1", "Item")
        .text("B1", "2026")
        .text("C1", "2027")
        .text("A2", ROW_LABEL)
        .number("B2", 14000)
        .number("C2", 14000)
        .text("A3", "Salaries")
        .number("B3", 41500)
        .number("C3", 43000)
        .text("A4", "Prepared by")
        .text("B4", SKIP_NOTE);
      return b.xlsx();
    };

    const cases: {
      sheet: string;
      lang: Language;
      titleIsClaim: boolean;
    }[] = [
      { sheet: "Regional Sales Forecast", lang: "en", titleIsClaim: false },
      { sheet: "销售预测", lang: "zh-CN", titleIsClaim: false },
      { sheet: "Plan", lang: "en", titleIsClaim: false },
      { sheet: CLAIM_SHEET, lang: "en", titleIsClaim: true },
    ];

    for (const each of cases) {
      const plans: Record<string, Plan> = {
        [each.sheet]: each.titleIsClaim
          ? { sort: "claim", verdict: "supported", quote: "Rent is 14,000 a year." }
          : { sort: "no" },
        [RENT_2026]: { verdict: "supported", quote: "Rent is 14,000 a year." },
        [RENT_2027]: { verdict: "supported", quote: "Rent is 14,000 a year." },
        [SALARIES_2026]: { verdict: "supported", quote: "Salaries are 41,500 a year." },
        [SALARIES_2027]: { verdict: "supported", quote: "Salaries are 41,500 a year." },
        [NOTE_2026]: { sort: "no" },
      };

      // Built-in Check (plus repeat press).
      const builtInCore = startCore(await createTempDataFolder(), {
        createChatModel: scriptedModels(
          scriptedModel((call) => checkReply(call, plans), { generate: checkGenerate(plans) }),
        ).createChatModel,
      });
      await builtInCore.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const sourcesA = await createSourceFolder();
      const [costA, bookA] = await addAndProcess(builtInCore, [
        await writeSourceFile(
          sourcesA,
          "Costs.md",
          "# Costs\n\nRent is 14,000 a year.\n\nSalaries are 41,500 a year.\n",
        ),
        await writeSourceFile(sourcesA, "Budget.xlsx", makeBook(each.sheet)),
      ]);
      if (!costA || !bookA) throw new Error("Missing workbook docs");
      const folderA = await builtInCore.createLibraryGroup({ name: "WB", description: "" });
      await builtInCore.assignDocumentGroup(costA.id, folderA.id);
      await builtInCore.assignDocumentGroup(bookA.id, folderA.id);
      const run1 = await builtInCore.checkItem({
        item: { kind: "file", documentId: bookA.id, contentHash: bookA.contentHash },
      });
      expect(run1.kind).toBe("app");
      const builtInEnd1 = await evalFileNow(
        builtInCore,
        bookA.id,
        bookA.contentHash,
        folderA.id,
        each.lang,
      );
      const run2 = await builtInCore.checkItem({
        item: { kind: "file", documentId: bookA.id, contentHash: bookA.contentHash },
      });
      expect(run2.kind).toBe("app");
      const builtInEnd2 = await evalFileNow(
        builtInCore,
        bookA.id,
        bookA.contentHash,
        folderA.id,
        each.lang,
      );
      if (each.sheet === "Regional Sales Forecast") {
        // Stale claim mark on a workbook row-label cell stays hidden via evaluateCheck's workbook context (kills MU15).
        const rawDoc = await builtInCore.readCheckDoc({
          kind: "file",
          documentId: bookA.id,
          contentHash: bookA.contentHash,
        });
        if (!rawDoc) throw new Error("Missing workbook check doc");
        const clone = new Y.Doc();
        Y.applyUpdate(clone, rawDoc.state);
        const skipped = readMindCheck(clone.getMap(MIND_SETTINGS_FIELD))?.skipped ?? [];
        expect(skipped).toContain(sentenceKey(each.sheet));
        expect(skipped).not.toContain(sentenceKey(SKIP_NOTE));
        expect(skipped).not.toContain(sentenceKey(ROW_LABEL));
        const texts: Y.XmlText[] = [];
        const collect = (node: Y.XmlFragment | Y.XmlElement) => {
          for (const child of node.toArray()) {
            if (child instanceof Y.XmlText) texts.push(child);
            else if (child instanceof Y.XmlElement) collect(child);
          }
        };
        collect(clone.getXmlFragment("blocks"));
        const sampleEntry = texts
          .flatMap((t) => t.toDelta())
          .flatMap((op) => Object.entries(op.attributes ?? {}))
          .find(([k, v]) => k.startsWith("claimCheck") && typeof v === "object" && v !== null);
        const sampleMark = sampleEntry?.[1] as Record<string, unknown> | undefined;
        const labelText = texts.find((t) => t.toString() === ROW_LABEL);
        expect(sampleMark).toBeDefined();
        expect(labelText).toBeDefined();
        if (sampleEntry && sampleMark && labelText) {
          labelText.format(0, ROW_LABEL.length, {
            [sampleEntry[0]]: { ...sampleMark, id: "stale-row-label-mark", text: ROW_LABEL },
          });
        }
        const mutatedView = evaluateFileCheck(
          { ...rawDoc, state: Y.encodeStateAsUpdate(clone) },
          {
            documents: await builtInCore.listDocuments(),
            keptCitationTexts: [],
            folderId: folderA.id,
          },
        );
        clone.destroy();
        expect(mutatedView.marks.some((m) => m.text === ROW_LABEL)).toBe(false);
      }
      await builtInCore.close();

      // Own-AI Check on the exact same workbook.
      let costId = "";
      let bookId = "";
      let bookHash = "";
      let folderId = "";
      let targetId = "";
      const progress: { done: number; total: number }[] = [];
      let ownStartToCheck = -1;
      let ownStartTotal = -1;
      const ownAi: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => true,
        status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
        run: async (request) => {
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          try {
            const rentCite = await citeIn(agent, costId, "Rent 14,000", "Rent is 14,000 a year.");
            const salaryCite = await citeIn(
              agent,
              costId,
              "Salaries 41,500",
              "Salaries are 41,500 a year.",
            );
            for (let turn = 0; turn < 5; turn++) {
              const task = structured<CheckTask>(
                await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId: targetId },
                }),
              );
              if (turn === 0) {
                const startView = await evalFileNow(ownCore, bookId, bookHash, folderId, each.lang);
                ownStartToCheck = startView?.view.evaluation.health.toCheck.length ?? -1;
                ownStartTotal = progress.at(-1)?.total ?? -1;
              }
              if (task.sentences.length === 0) break;
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: targetId,
                  task: task.task,
                  results: task.sentences.map((s) => {
                    if (s.text === each.sheet) {
                      return each.titleIsClaim
                        ? { n: s.n, verdict: "supported", cites: [rentCite] }
                        : { n: s.n, verdict: "nothing to check" };
                    }
                    if (s.text === SKIP_NOTE) {
                      return { n: s.n, verdict: "nothing to check" };
                    }
                    const cite = s.text === "14000" ? rentCite : salaryCite;
                    return { n: s.n, verdict: "supported", cites: [cite] };
                  }),
                },
              });
            }
            return { kind: "finished", reply: "Done." };
          } finally {
            await agent.close();
          }
        },
      };
      const { core: ownCore } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi },
        { modelSetUp: false },
      );
      const sourcesB = await createSourceFolder();
      const [costB, bookB] = await addAndProcess(ownCore, [
        await writeSourceFile(
          sourcesB,
          "Costs.md",
          "# Costs\n\nRent is 14,000 a year.\n\nSalaries are 41,500 a year.\n",
        ),
        await writeSourceFile(sourcesB, "Budget.xlsx", makeBook(each.sheet)),
      ]);
      if (!costB || !bookB) throw new Error("Missing own-AI workbook docs");
      costId = costB.id;
      bookId = bookB.id;
      bookHash = bookB.contentHash;
      const folderB = await ownCore.createLibraryGroup({ name: "WB", description: "" });
      folderId = folderB.id;
      await ownCore.assignDocumentGroup(costB.id, folderB.id);
      await ownCore.assignDocumentGroup(bookB.id, folderB.id);
      await ownCore.setAgentsEnabled(true);
      await ownCore.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folderB.id],
        propose: false,
      });
      const offProg = ownCore.on("agents.ownCheckProgress", (ev) => {
        if (ev.mindId === targetId) progress.push({ done: ev.done, total: ev.total });
      });
      const doneOwn = new Promise<void>((resolve) => {
        const off = ownCore.on("agents.ownCheck", (ev) => {
          if (ev.mindId === targetId) {
            off();
            resolve();
          }
        });
      });
      const startOwn = await ownCore.checkItem({
        item: { kind: "file", documentId: bookB.id, contentHash: bookB.contentHash },
      });
      expect(startOwn.kind).toBe("own-ai");
      if (startOwn.kind !== "own-ai") throw new Error("Expected own-ai");
      targetId = startOwn.targetId;
      await doneOwn;
      offProg();
      const ownEnd = await evalFileNow(ownCore, bookB.id, bookB.contentHash, folderB.id, each.lang);
      await ownCore.close();

      const expectedSupported = each.titleIsClaim ? 5 : 4;
      const expectedSkipped = each.titleIsClaim ? 1 : 2;

      expect(ownStartTotal).toBe(6);
      expect(ownStartToCheck).toBe(6);

      for (const snap of [builtInEnd1, builtInEnd2, ownEnd]) {
        expect(snap).not.toBeNull();
        if (!snap) continue;
        expect(snap.view.evaluation.wholeCheck).toBe(true);
        expect(snap.view.evaluation.health.toCheck).toHaveLength(0);
        expect(snap.view.evaluation.health.supported).toBe(expectedSupported);
        expect(snap.view.evaluation.health.skipped).toBe(expectedSkipped);
        expect(snap.view.marks).toHaveLength(expectedSupported);
        expect(snap.view.marks.some((m) => m.text === each.sheet)).toBe(each.titleIsClaim);
        expect(snap.button.kind).toBe("checked");
      }
    }
  }, 180_000);

  // protects=short 1-word and 2-word headings and paragraphs agree across progress total, card, button, and marks at start, middle, and end in EN and zh-CN; built-in opinions in headings are omitted and checkable via Check anyway (#4374); fails_when=short lines are hidden from start counts, built-in and own-AI disagree, or opinion headings cannot be omitted or checked anyway
  test("short 1-word and 2-word lines agree at start, middle, and end (en and zh-CN) and opinion headings omit and check anyway", async () => {
    const suites: {
      lang: Language;
      sourceName: string;
      sourceBody: string;
      wordName: string;
      lines: {
        text: string;
        heading?: number;
        ownVerdict: "nothing to check" | "supported" | "own view";
        sort: "no" | "claim" | "note";
        quote?: string;
      }[];
      opinionHeading: string;
      opinionQuote: string;
    }[] = [
      {
        lang: "en",
        sourceName: "Short-Source.md",
        sourceBody:
          "# Source\n\nRevenue doubled in Q3 2026.\nWeekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.\nThe ferry connects two island communities.\n",
        wordName: "Short-Lines.docx",
        lines: [
          {
            text: "Kestrel Bay ferry study",
            heading: 1,
            ownVerdict: "nothing to check",
            sort: "no",
          },
          { text: "Overview", ownVerdict: "nothing to check", sort: "no" },
          { text: "Next steps", heading: 2, ownVerdict: "nothing to check", sort: "no" },
          { text: "Why the ferry matters", heading: 2, ownVerdict: "own view", sort: "note" },
          {
            text: "Revenue doubled.",
            heading: 2,
            ownVerdict: "supported",
            sort: "claim",
            quote: "Revenue doubled in Q3 2026.",
          },
          {
            text: "Weekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.",
            ownVerdict: "supported",
            sort: "claim",
            quote: "Weekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.",
          },
          { text: "Key takeaways", ownVerdict: "nothing to check", sort: "no" },
          { text: "References", heading: 2, ownVerdict: "nothing to check", sort: "no" },
        ],
        opinionHeading: "Why the ferry matters",
        opinionQuote: "The ferry connects two island communities.",
      },
      {
        lang: "zh-CN",
        sourceName: "短行底稿.md",
        sourceBody:
          "# 底稿\n\n隼湾07:40早班渡轮在2026年第三季度日均载客412人。\n货运厢车在07:05至07:25集中进港并共用唯一坡道。\n渡轮连接了两个海岛社区。\n",
        wordName: "短行简报.docx",
        lines: [
          { text: "隼湾渡轮客流研究", heading: 1, ownVerdict: "nothing to check", sort: "no" },
          { text: "概述", heading: 2, ownVerdict: "nothing to check", sort: "no" },
          { text: "简介", ownVerdict: "nothing to check", sort: "no" },
          { text: "渡轮为何重要", heading: 2, ownVerdict: "own view", sort: "note" },
          {
            text: "隼湾07:40早班渡轮在2026年第三季度日均载客412人。",
            heading: 2,
            ownVerdict: "supported",
            sort: "claim",
            quote: "隼湾07:40早班渡轮在2026年第三季度日均载客412人。",
          },
          {
            text: "货运厢车在07:05至07:25集中进港并共用唯一坡道。",
            ownVerdict: "supported",
            sort: "claim",
            quote: "货运厢车在07:05至07:25集中进港并共用唯一坡道。",
          },
          { text: "注", heading: 2, ownVerdict: "nothing to check", sort: "no" },
          { text: "完", ownVerdict: "nothing to check", sort: "no" },
        ],
        opinionHeading: "渡轮为何重要",
        opinionQuote: "渡轮连接了两个海岛社区。",
      },
    ];

    for (const suite of suites) {
      let sourceId = "";
      let wordId = "";
      let wordHash = "";
      let folderId = "";
      let targetId = "";
      const progress: { done: number; total: number }[] = [];
      let startSnap: { total: number; toCheck: number; marks: number } | null = null;
      let midSnap: { done: number; total: number; toCheck: number; skipped: number } | null = null;
      const ownAi: OwnAiRunner = {
        installed: async () => true,
        purge: async () => true,
        choosesModes: () => true,
        status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
        run: async (request) => {
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          try {
            const first = structured<CheckTask>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: targetId },
              }),
            );
            const atStart = await evalFileNow(ownCore, wordId, wordHash, folderId, suite.lang);
            startSnap = {
              total: progress.at(-1)?.total ?? -1,
              toCheck: atStart?.view.evaluation.health.toCheck.length ?? -1,
              marks: atStart?.view.marks.length ?? -1,
            };
            const cites = new Map<string, string>();
            for (const line of suite.lines) {
              if (line.ownVerdict === "supported" && line.quote) {
                cites.set(line.text, await citeIn(agent, sourceId, line.quote, line.quote));
              }
            }
            const resultOf = (s: { n: number; text: string }) => {
              const line = suite.lines.find((l) => l.text === s.text);
              if (!line || line.ownVerdict === "nothing to check")
                return { n: s.n, verdict: "nothing to check" };
              if (line.ownVerdict === "own view") return { n: s.n, verdict: "own view" };
              return { n: s.n, verdict: "supported", cites: [cites.get(s.text)] };
            };
            // Report first 3 short/title lines as nothing to check.
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: targetId,
                task: first.task,
                results: first.sentences.slice(0, 3).map(resultOf),
              },
            });
            const atMid = await evalFileNow(ownCore, wordId, wordHash, folderId, suite.lang);
            const midProg = progress.at(-1);
            midSnap = {
              done: midProg?.done ?? -1,
              total: midProg?.total ?? -1,
              toCheck: atMid?.view.evaluation.health.toCheck.length ?? -1,
              skipped: atMid?.view.evaluation.health.skipped ?? -1,
            };
            // Report the rest across batches until finished.
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: targetId,
                task: first.task,
                results: first.sentences.slice(3).map(resultOf),
              },
            });
            for (;;) {
              const batch = structured<CheckTask>(
                await agent.callTool({
                  name: "check_mind_yourself",
                  arguments: { mindId: targetId },
                }),
              );
              if (batch.sentences.length === 0) break;
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: targetId,
                  task: batch.task,
                  results: batch.sentences.map(resultOf),
                },
              });
            }
            return { kind: "finished", reply: "Done." };
          } finally {
            await agent.close();
          }
        },
      };

      const { core: ownCore } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi },
        { modelSetUp: false },
      );
      const sourcesA = await createSourceFolder();
      const wordPathA = join(sourcesA, suite.wordName);
      await writeFile(
        wordPathA,
        docxOf(
          suite.lines.map((l) => ({ text: l.text, ...(l.heading && { heading: l.heading }) })),
        ),
      );
      const [srcA, docA] = await addAndProcess(ownCore, [
        await writeSourceFile(sourcesA, suite.sourceName, suite.sourceBody),
        wordPathA,
      ]);
      if (!srcA || !docA) throw new Error("Missing docs");
      sourceId = srcA.id;
      wordId = docA.id;
      wordHash = docA.contentHash;
      const folderA = await ownCore.createLibraryGroup({
        name: `Short-${suite.lang}`,
        description: "",
      });
      folderId = folderA.id;
      await ownCore.assignDocumentGroup(srcA.id, folderA.id);
      await ownCore.assignDocumentGroup(docA.id, folderA.id);
      await ownCore.setAgentsEnabled(true);
      await ownCore.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folderA.id],
        propose: false,
      });
      const offProg = ownCore.on("agents.ownCheckProgress", (ev) => {
        if (ev.mindId === targetId) progress.push({ done: ev.done, total: ev.total });
      });
      const doneOwn = new Promise<void>((resolve) => {
        const off = ownCore.on("agents.ownCheck", (ev) => {
          if (ev.mindId === targetId) {
            off();
            resolve();
          }
        });
      });
      const startedOwn = await ownCore.checkItem({
        item: { kind: "file", documentId: docA.id, contentHash: docA.contentHash },
      });
      if (startedOwn.kind !== "own-ai") throw new Error("Expected own-ai");
      targetId = startedOwn.targetId;
      await doneOwn;
      offProg();
      const ownEnd = await evalFileNow(ownCore, docA.id, docA.contentHash, folderA.id, suite.lang);
      await ownCore.close();

      // Start: all 8 lines (including 1-word and 2-word headings/paragraphs) agree across progress and card.
      expect(startSnap).toEqual({ total: 8, toCheck: 8, marks: 0 });
      // Middle: 3 skipped, 5 remaining to check (3 + 5 = 8).
      expect(midSnap).toEqual({ done: 3, total: 8, toCheck: 5, skipped: 3 });
      // End: 2 supported, 1 own view, 5 skipped, 0 toCheck, Checked.
      expect(ownEnd?.view.evaluation.wholeCheck).toBe(true);
      expect(ownEnd?.view.evaluation.health.supported).toBe(2);
      expect(ownEnd?.view.evaluation.health.ownViews).toHaveLength(1);
      expect(ownEnd?.view.evaluation.health.skipped).toBe(5);
      expect(ownEnd?.view.evaluation.health.toCheck).toHaveLength(0);
      expect(ownEnd?.button.kind).toBe("checked");

      // Built-in Check on the exact same short-line Word file + Check anyway on the opinion heading (kills MU10 & MU11).
      const plans: Record<string, Plan> = {};
      for (const line of suite.lines) {
        if (line.sort === "no") plans[line.text] = { sort: "no" };
        else if (line.sort === "note") {
          plans[line.text] = {
            sort: "note",
            verdict: "supported",
            quote: suite.opinionQuote,
          };
        } else {
          plans[line.text] = { sort: "claim", verdict: "supported", quote: line.quote };
        }
      }
      const { core: appCore } = await startAgentsCore(
        checkingModel(plans, []),
        {},
        { modelSetUp: true },
      );
      const sourcesB = await createSourceFolder();
      const wordPathB = join(sourcesB, suite.wordName);
      await writeFile(
        wordPathB,
        docxOf(
          suite.lines.map((l) => ({ text: l.text, ...(l.heading && { heading: l.heading }) })),
        ),
      );
      const [srcB, docB] = await addAndProcess(appCore, [
        await writeSourceFile(sourcesB, suite.sourceName, suite.sourceBody),
        wordPathB,
      ]);
      if (!srcB || !docB) throw new Error("Missing built-in short docs");
      const folderB = await appCore.createLibraryGroup({
        name: `ShortApp-${suite.lang}`,
        description: "",
      });
      await appCore.assignDocumentGroup(srcB.id, folderB.id);
      await appCore.assignDocumentGroup(docB.id, folderB.id);
      const appRun = await appCore.checkItem({
        item: { kind: "file", documentId: docB.id, contentHash: docB.contentHash },
      });
      expect(appRun.kind).toBe("app");
      if (appRun.kind !== "app") throw new Error("Expected app");
      const appEnd = await evalFileNow(appCore, docB.id, docB.contentHash, folderB.id, suite.lang);
      expect(appEnd?.view.evaluation.wholeCheck).toBe(true);
      expect(appEnd?.view.evaluation.health.supported).toBe(2);
      expect(appEnd?.view.evaluation.health.skipped).toBe(5);
      // Opinion heading is omitted from toCheck (kills MU10).
      expect(appEnd?.view.evaluation.health.toCheck).toHaveLength(0);
      expect(appEnd?.button.kind).toBe("checked");

      // Trigger Check anyway on the omitted opinion heading (kills MU11).
      const checkDoc = await appCore.readCheckDoc({
        kind: "file",
        documentId: docB.id,
        contentHash: docB.contentHash,
      });
      if (!checkDoc) throw new Error("Missing check doc");
      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, checkDoc.state);
      const opinions = readOpinionSentences(ydoc);
      ydoc.destroy();
      const headingOpinion = opinions.find((each) => each.text === suite.opinionHeading);
      expect(headingOpinion).toBeDefined();
      const opinionSpan = headingOpinion?.parts[0]?.span;
      if (!headingOpinion || !opinionSpan) throw new Error("Missing heading opinion");
      const checkedAnyway = await appCore.checkSentences({
        mindId: checkDoc.targetId,
        requestId: `req-opinion-${suite.lang}`,
        action: "check-against-documents",
        from: { blockId: headingOpinion.blockId, offset: 0 },
        to: { blockId: headingOpinion.blockId, offset: headingOpinion.text.length },
        part: { id: headingOpinion.id, span: opinionSpan },
      });
      expect(checkedAnyway.kind).toBe("checked");
      const afterAnyway = await evalFileNow(
        appCore,
        docB.id,
        docB.contentHash,
        folderB.id,
        suite.lang,
      );
      expect(afterAnyway?.view.evaluation.health.supported).toBe(3);
      expect(afterAnyway?.view.marks.some((m) => m.text === suite.opinionHeading)).toBe(true);
      await appCore.close();
    }
  }, 180_000);

  // protects=built-in Check stopped by cap records stop, a completing re-check clears stop, a later own-AI Check preserves built-in heading skips, readNoteState and check record count unchecked headings, and listAiOutputs reports needsCheck for a heading-only file (#4374); fails_when=MU1, MU3, MU4, MU7, MU9, or fileHasUncheckedText breaks
  test("stop and complete run metadata, own-AI preserves built-in heading skips, readNoteState/checkRecord/listAiOutputs count file headings", async () => {
    const TITLE = "Kestrel Bay ferry study";
    const HEADING_CLAIM =
      "The 07:40 crossing from Kestrel Bay carried 412 passengers on average in Q3 2026.";
    const BODY_CLAIM =
      "Weekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.";
    const SOURCE_BODY = `# Source\n\n${HEADING_CLAIM}\n${BODY_CLAIM}\n`;

    // 1. Built-in stop on monthly cap (kills MU3), then complete on re-check (kills MU4), then own-AI preserves heading skip (kills MU1).
    const plans: Record<string, Plan> = {
      [TITLE]: { sort: "no" },
      [HEADING_CLAIM]: { sort: "claim", verdict: "supported", quote: HEADING_CLAIM },
      [BODY_CLAIM]: { sort: "claim", verdict: "supported", quote: BODY_CLAIM },
    };
    let coreStop: Core | null = null;
    let triggerCap = true;
    let src1Id = "";
    let resumedTargetId = "";
    const stopModel = scriptedModel((call) => checkReply(call, plans), {
      generate: (call) => {
        if (triggerCap && call.question === "find-claims") {
          void coreStop?.updateSettings({ user: { monthlyCap: { amount: 0, currency: "USD" } } });
        }
        return checkGenerate(plans)(call);
      },
    });
    const ownAiRecheck: OwnAiRunner = {
      installed: async () => true,
      purge: async () => true,
      choosesModes: () => true,
      status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
      run: async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          const againTask = structured<CheckTask>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: resumedTargetId, again: true },
            }),
          );
          const c1 = await citeIn(agent, src1Id, HEADING_CLAIM, HEADING_CLAIM);
          const c2 = await citeIn(agent, src1Id, BODY_CLAIM, BODY_CLAIM);
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: resumedTargetId,
              task: againTask.task,
              results: againTask.sentences.map((s) => ({
                n: s.n,
                verdict: "supported",
                cites: [s.text === HEADING_CLAIM ? c1 : c2],
              })),
            },
          });
          return { kind: "finished", reply: "Done." };
        } finally {
          await agent.close();
        }
      },
    };
    const startedStop = await startAgentsCore(
      stopModel,
      { ownAi: ownAiRecheck },
      { modelSetUp: false },
    );
    coreStop = startedStop.core;
    coreStop.on(
      "consent.requested",
      (asked) => void coreStop?.respondToConsent(asked.requestId, true),
    );
    await coreStop.saveChatProvider({
      kind: "anthropic",
      modelId: "claude-haiku-5-5",
      apiKey: "sk-test",
    });
    const sources1 = await createSourceFolder();
    const word1Path = join(sources1, "Stop-Resume.docx");
    await writeFile(
      word1Path,
      docxOf([
        { text: TITLE, heading: 1 },
        { text: HEADING_CLAIM, heading: 2 },
        { text: BODY_CLAIM },
      ]),
    );
    const [src1, doc1] = await addAndProcess(coreStop, [
      await writeSourceFile(sources1, "Source.md", SOURCE_BODY),
      word1Path,
    ]);
    if (!src1 || !doc1) throw new Error("Missing stop-resume docs");
    src1Id = src1.id;
    const folder1 = await coreStop.createLibraryGroup({ name: "Stop", description: "" });
    await coreStop.assignDocumentGroup(src1.id, folder1.id);
    await coreStop.assignDocumentGroup(doc1.id, folder1.id);

    const stoppedRun = await coreStop.checkItem({
      item: { kind: "file", documentId: doc1.id, contentHash: doc1.contentHash },
    });
    expect(stoppedRun.kind).toBe("app");
    if (stoppedRun.kind !== "app") throw new Error("Expected app stop");
    const stoppedDoc = await coreStop.readCheckDoc({
      kind: "file",
      documentId: doc1.id,
      contentHash: doc1.contentHash,
    });
    if (!stoppedDoc) throw new Error("Missing stopped checkDoc");
    const readRun = (state: Uint8Array) => {
      const d = new Y.Doc();
      Y.applyUpdate(d, state);
      const r = readMindCheck(d.getMap(MIND_SETTINGS_FIELD));
      d.destroy();
      return r;
    };
    // MU3: stop recorded on MindCheckRun.
    expect(readRun(stoppedDoc.state)?.stop).not.toBeNull();
    const stoppedEval = await evalFileNow(coreStop, doc1.id, doc1.contentHash, folder1.id, "en");
    expect(stoppedEval?.view.evaluation.wholeCheck).toBe(false);
    expect(stoppedEval?.view.evaluation.health.toCheck).toHaveLength(2);
    expect(stoppedEval?.view.marks.find((mark) => mark.text === HEADING_CLAIM)?.state).toBe(
      "not-checked",
    );

    // Lift cap and finish on second press (needsSort === false) -> MU4: stop cleared and wholeCheck becomes true.
    triggerCap = false;
    await coreStop.updateSettings({ user: { monthlyCap: null } });
    const resumedRun = await coreStop.checkItem({
      item: { kind: "file", documentId: doc1.id, contentHash: doc1.contentHash },
    });
    expect(resumedRun.kind).toBe("app");
    const resumedDoc = await coreStop.readCheckDoc({
      kind: "file",
      documentId: doc1.id,
      contentHash: doc1.contentHash,
    });
    if (!resumedDoc) throw new Error("Missing resumed checkDoc");
    expect(readRun(resumedDoc.state)?.stop).toBeNull();
    const resumedEval = await evalFileNow(coreStop, doc1.id, doc1.contentHash, folder1.id, "en");
    expect(resumedEval?.view.evaluation.wholeCheck).toBe(true);
    expect(resumedEval?.view.evaluation.health.toCheck).toHaveLength(0);

    // Connect an agent and run an own-AI Check on the already-sorted file -> MU1: heading skip stays preserved!
    resumedTargetId = resumedDoc.targetId;
    await coreStop.setAgentsEnabled(true);
    const pairing1 = await coreStop.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder1.id],
      propose: false,
    });
    const ownDone1 = new Promise<void>((resolve) => {
      const off = coreStop?.on("agents.ownCheck", (ev) => {
        if (ev.mindId === resumedDoc.targetId) {
          off?.();
          resolve();
        }
      });
    });
    const ownStart1 = await coreStop.checkItem({
      item: { kind: "file", documentId: doc1.id, contentHash: doc1.contentHash },
      pairingId: pairing1.pairing.id,
    });
    expect(ownStart1.kind).toBe("own-ai");
    await ownDone1;
    const afterOwn = await evalFileNow(coreStop, doc1.id, doc1.contentHash, folder1.id, "en");
    expect(afterOwn?.view.evaluation.health.toCheck).toHaveLength(0);
    expect(afterOwn?.view.evaluation.health.skipped).toBe(1);
    expect(afterOwn?.view.evaluation.wholeCheck).toBe(true);
    await coreStop.close();

    // 2. Unchecked heading in a verified file: readNoteState (MU7), saveCheckRecord CSV (MU9), and listAiOutputs needsCheck (Item 5).
    const keptCanvases = await createTempDataFolder();
    const { core: coreHand } = await startAgentsCore(
      checkingModel({}, []),
      { canvasFiles: createCanvasFiles(join(keptCanvases, "Canvases")) },
      { modelSetUp: false },
    );
    const sources2 = await createSourceFolder();
    const headingOnlyPath = join(sources2, "Heading-Only.docx");
    await writeFile(headingOnlyPath, docxOf([{ text: HEADING_CLAIM, heading: 2 }]));
    const [src2] = await addAndProcess(coreHand, [
      await writeSourceFile(sources2, "Source.md", SOURCE_BODY),
    ]);
    if (!src2) throw new Error("Missing source 2");
    const folder2 = await coreHand.createLibraryGroup({ name: "Handed", description: "" });
    await coreHand.assignDocumentGroup(src2.id, folder2.id);
    await coreHand.setAgentsEnabled(true);
    const pairing2 = await coreHand.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder2.id],
      propose: true,
    });
    const agent2 = await connectLegacyAgent(pairing2.launch);
    let handedMindId = "";
    try {
      const handed = structured<{ mindId: string }>(
        await agent2.callTool({
          name: "hand_over_file",
          arguments: { path: headingOnlyPath, folderId: folder2.id },
        }),
      );
      handedMindId = handed.mindId;

      // Item 5: fileHasUncheckedText counts headings so listAiOutputs marks heading-only file needsCheck = true.
      const beforeOutputs = await coreHand.listAiOutputs();
      const beforeItem = beforeOutputs.find((each) => each.file?.mindId === handedMindId);
      expect(beforeItem?.file?.needsCheck).toBe(true);

      // MU7: readNoteState counts unchecked headings when verification !== null.
      const client = await connectToMind(coreHand, handedMindId);
      const docs2 = await coreHand.listDocuments();
      const stateBefore = readNoteState({
        doc: client.doc,
        cellFigures: [],
        footing: [],
        documents: docs2,
        keptCitationTexts: [],
        folderId: folder2.id,
      });
      expect(stateBefore.health.toCheck).toHaveLength(1);

      // MU9: checkRecord readRecord counts unchecked headings when verification !== null.
      const recordBefore = readRecord({
        fragment: client.doc.getXmlFragment("blocks"),
        language: "en",
        documents: docs2,
        kept: [],
        folderId: folder2.id,
        title: "",
        t: (key, params) => translate("en", key, params),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
      });
      expect(recordBefore.notChecked).toBe(1);
      await client.settled();

      // Check the heading with own-AI -> listAiOutputs now marks needsCheck = false.
      const task = structured<CheckTask>(
        await agent2.callTool({ name: "check_mind_yourself", arguments: { mindId: handedMindId } }),
      );
      expect(task.sentences.map((s) => s.text)).toEqual([HEADING_CLAIM]);
      const cite = await citeIn(agent2, src2.id, HEADING_CLAIM, HEADING_CLAIM);
      await agent2.callTool({
        name: "report_check",
        arguments: {
          mindId: handedMindId,
          task: task.task,
          results: [{ n: 1, verdict: "supported", cites: [cite] }],
        },
      });
      const afterOutputs = await coreHand.listAiOutputs();
      const afterItem = afterOutputs.find((each) => each.file?.mindId === handedMindId);
      expect(afterItem?.file?.needsCheck).toBe(false);
    } finally {
      await agent2.close();
    }
    await coreHand.close();
  }, 120_000);
});
