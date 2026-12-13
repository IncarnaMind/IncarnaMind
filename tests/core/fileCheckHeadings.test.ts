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
import type { Core } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import type { Language } from "../../src/core/language";
import { translate } from "../../src/shared/i18n";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { checkRows } from "../../src/renderer/src/editor/healthCounts";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { readNoteState } from "../../src/renderer/src/noteState";
import { itemCheckButtonView } from "../../src/renderer/src/viewer/fileCheckProblem";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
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

    // protects=a Note with the exact same title and claim-stating headings stays unchanged under both own-AI and built-in Check: headings stay out of lines, counts, and marks (#4374); fails_when=a Note counts or marks a heading
    test(`Note with headings stays unchanged under own-AI and built-in Check (${locale.lang})`, async () => {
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
            drawnSentences = drawn.sentences.map((s) => s.text);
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
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: noteId,
                task: drawn.task,
                results: [
                  { n: 1, verdict: "supported", cites: [citeSupported] },
                  {
                    n: 2,
                    verdict: "contradicted",
                    cites: [citeContradicted],
                    explanation: locale.saysContradicted,
                  },
                ],
              },
            });
            return { kind: "finished", reply: "Done." };
          } finally {
            await agent.close();
          }
        },
      };

      const plans: Record<string, Plan> = {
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

      // Own AI on a Note omits both headings completely.
      expect(drawnSentences).toEqual([locale.supportedBody, locale.contradictedBody]);
      const afterOwn = readNoteState({
        doc: clientOwn.doc,
        cellFigures: [],
        footing: [],
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      expect(afterOwn.health.supported).toBe(1);
      expect(afterOwn.health.contradicted).toHaveLength(1);
      expect(afterOwn.health.toCheck).toHaveLength(0);

      // Built-in check on a second Note with the exact same headings omits both headings completely.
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
      expect(builtInResult).toMatchObject({ kind: "checked", sentences: 2 });
      await clientBuiltIn.settled();
      const afterBuiltIn = readNoteState({
        doc: clientBuiltIn.doc,
        cellFigures: [],
        footing: [],
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      expect(afterBuiltIn.health.supported).toBe(1);
      expect(afterBuiltIn.health.contradicted).toHaveLength(1);
      expect(afterBuiltIn.health.toCheck).toHaveLength(0);
    }, 60_000);
  }
});
