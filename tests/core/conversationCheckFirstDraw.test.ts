/**
 * Small first draw on Note-conversation Checks (#4036):
 * - Page one of a Check in the Note's conversation takes `adapters.checkFirstDraw` sentences
 *   (default 3, `DEFAULT_CHECK_FIRST_DRAW`) unless the waiting sentences fit inside
 *   `CONVERSATION_ONE_TURN_MAX_SENTENCES` (3), while every later page stays up to
 *   `CONVERSATION_CHECK_PAGE_SENTENCES` (90) inside the program's result bound.
 * - Covers all eleven cases through the core's public interface with the scripted model,
 *   asserting both what the model is handed and what the User sees.
 */
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import {
  type AgentCheckFrame,
  CONVERSATION_CHECK_PAGE_SENTENCES,
} from "../../src/core/agents/access";
import {
  CONVERSATION_ONE_TURN_MAX_SENTENCES,
  CONVERSATION_WORKBOOK_PAGE_SENTENCES,
  conversationCheckPageCap,
  DEFAULT_CHECK_FIRST_DRAW,
  ONE_TURN_NOTE_MAX_SENTENCES,
} from "../../src/core/agents/checkFirstDraw";
import type { NoteConversationClientId } from "../../src/core/agents/clients";
import { ANTIGRAVITY_RESULT_BYTES } from "../../src/core/agents/hostResultLimits";
import { workbookRowKeyOf } from "../../src/core/agents/workbookPageSize";
import {
  type AgentLaunch,
  MIND_SETTINGS_FIELD,
  type NoteRequestStart,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { referencesLeftOutOf } from "../../src/renderer/src/editor/referencesLeftOut";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { writeVerification } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { drawPastRuleParts } from "../helpers/checkRuleParts";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { columnLetters, WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { editMind, heading, note, readMind, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";
import { xlsxPackage } from "../helpers/office";
import { called } from "../helpers/ownRunShared";
import { ALDRIDGE, BHATIA, COLE, reader } from "../helpers/referenceLists";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type CiteValue = string | { file: string; quote: string };

const requestOfAgent = new WeakMap<Agent, RunRequest>();
let activeConvFiles = false;

interface DrawnSentence {
  n: number;
  text: string;
  frame?: number;
  cell?: string;
  passages?: string[];
}

interface DrawnPassage {
  ref?: string;
  passageId: string;
  document?: string;
  documentId?: string;
  text: string;
}

interface DrawnReference {
  b: number;
  text: string;
}

interface DrawnTaskResult {
  task: string;
  how?: string;
  more?: string;
  left?: number;
  frames?: AgentCheckFrame[];
  sheets?: string[];
  sentences: DrawnSentence[];
  references?: DrawnReference[];
  passages?: DrawnPassage[];
}

interface ReportResult {
  marked: number;
  task?: string;
  how?: string;
  next?: string | null;
  left?: number;
  frames?: AgentCheckFrame[];
  sheets?: string[];
  sentences?: DrawnSentence[];
  references?: DrawnReference[];
  passages?: DrawnPassage[];
}

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

const sentenceEn = (i: number): string =>
  `Harbour crossing ${i} carried ${10_000 + i} passengers in 2025.`;

const sentenceZh = (i: number): string => `港口航线第${i}班在2025年运送了${10_000 + i}名乘客。`;

const extractPreloadedOffer = (prompt: string): DrawnTaskResult | null => {
  const match = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
  return match?.[1] ? (JSON.parse(match[1]) as DrawnTaskResult) : null;
};

const convOf = (start: NoteRequestStart): string => {
  if (start.kind !== "started") throw new Error(`Expected started, got ${start.kind}`);
  return start.conversationId;
};

function gate() {
  let reach!: () => void;
  let release!: () => void;
  const at = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { at, shut, reached: reach, open: release };
}

function makeRunner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  let failure: unknown = null;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (c) => c === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      const agent = await connectLegacyAgent(request.server as AgentLaunch);
      requestOfAgent.set(agent, request);
      try {
        return await act(agent, request);
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        await agent.close();
      }
    },
  };
  return { adapter, runs, failure: () => failure };
}

async function citeFor(
  agent: Agent,
  text: string,
  cache: Map<string, CiteValue>,
  fallbackQuery?: string,
): Promise<CiteValue> {
  const cached = cache.get(text);
  if (cached) return cached;
  const req = requestOfAgent.get(agent);
  const folder = req ? filesFolderOf(req) : null;
  if (folder) {
    const cited = await fileCitation(folder, text);
    if (!cited) throw new Error(`No file citation found for: ${text}`);
    cache.set(text, cited);
    return cited;
  }
  const found = structured<{ passages: { passageId: string; text: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: fallbackQuery ?? text } }),
  ).passages[0];
  const cited = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: [{ passageId: found?.passageId ?? "", quote: text }] },
    }),
  ).citations[0]?.cite;
  if (!cited) throw new Error(`No citation found for: ${text}`);
  cache.set(text, cited);
  return cited;
}

async function reportSupported(
  agent: Agent,
  mindId: string,
  task: string,
  sentences: readonly DrawnSentence[],
  cache: Map<string, CiteValue>,
  headings: ReadonlySet<string> = new Set(),
): Promise<ReportResult> {
  const results = [];
  for (const s of sentences) {
    results.push(
      headings.has(s.text)
        ? { n: s.n, verdict: "nothing to check" }
        : { n: s.n, verdict: "supported", cites: [await citeFor(agent, s.text, cache)] },
    );
  }
  return structured<ReportResult>(
    await agent.callTool({ name: "report_check", arguments: { mindId, task, results } }),
  );
}

async function setupConversationNote(
  adapter: OwnAiRunner,
  options: {
    sentences: readonly string[];
    client?: NoteConversationClientId;
    extraReportLines?: readonly string[];
    extraAdapters?: Partial<CoreAdapters>;
    language?: "en" | "zh-CN";
    title?: string;
    docTitle?: string;
  },
) {
  const client = options.client ?? "claude-code";
  const filesAdapters = await ownAiWithFiles(adapter, activeConvFiles);
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ...filesAdapters, ...options.extraAdapters },
    { modelSetUp: false },
  );
  if (options.language) {
    await core.updateSettings({ user: { language: options.language } });
  }
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const sources = await createSourceFolder();
  const reportLines = [...options.sentences, ...(options.extraReportLines ?? [])];
  const reportContent = `# ${options.docTitle ?? "Harbour Report"}\n\n${reportLines.join("\n\n")}\n`;
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, `${options.docTitle ?? "Harbour-Report"}.md`, reportContent),
  ]);
  if (!doc) throw new Error("Missing seeded Document");
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const connected = await core.connectAgent({
    name: client,
    client,
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({
    title: options.title ?? "Harbour crossings",
    folderId: folder.id,
  });
  const mindClient = await connectToMind(core, mind.id);
  writeMind(
    mindClient,
    options.sentences.map((text) => note(text)),
  );
  await mindClient.settled();

  const turns: NoteTurnEvent[] = [];
  const endedTurns: NoteTurnEvent[] = [];
  const offTurn = core.on("agents.noteTurn", (event) => {
    turns.push(event);
    if (event.state !== "working") endedTurns.push(event);
  });
  const checkEnds: OwnAiCheckEnd[] = [];
  const offOwnCheck = core.on("agents.ownCheck", (event) => checkEnds.push(event));
  const offConsent = core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });

  const ended = async (count: number, timeout = 30_000) => {
    await expect.poll(() => endedTurns.length, { timeout }).toBeGreaterThanOrEqual(count);
    return endedTurns[count - 1];
  };

  const counts = async () => {
    await mindClient.settled();
    const view = await noteCheckView(core, mind.id);
    try {
      return {
        supported: view.health.supported,
        notChecked: view.health.unexamined.length + view.health.unchecked.length,
        stateNotChecked: view.state?.notChecked ?? 0,
        wholeCheck: view.wholeCheck,
        cantCheck: view.state?.cantCheck ?? 0,
        marks: view.marks,
      };
    } finally {
      view.client.doc.destroy();
    }
  };

  return {
    core,
    folderId: folder.id,
    doc,
    mindId: mind.id,
    mindClient,
    pairingId: connected.pairing.id,
    turns,
    checkEnds,
    ended,
    counts,
    cleanup: () => {
      offTurn();
      offOwnCheck();
      offConsent();
      mindClient.doc.destroy();
    },
  };
}

describe("Note-conversation small first draw (#4036)", () => {
  beforeAll(buildAgentShim, 120_000);

  // protects=conversationCheckPageCap keeps first page at checkFirstDraw (default 3) unless pending fits inside CONVERSATION_ONE_TURN_MAX_SENTENCES, keeps later pages at CONVERSATION_CHECK_PAGE_SENTENCES (90), and aligns straddling workbook rows; fails_when=first page jumps to 90, a <=3 Note splits, or a bad checkFirstDraw overflows 90
  it("computes page caps through conversationCheckPageCap with one named one-turn constant", () => {
    expect(CONVERSATION_ONE_TURN_MAX_SENTENCES).toBe(ONE_TURN_NOTE_MAX_SENTENCES);
    const prose = (n: number) => Array.from({ length: n }, () => ({}));
    expect(conversationCheckPageCap(prose(200), true, {})).toEqual({
      pageCap: DEFAULT_CHECK_FIRST_DRAW,
      isWorkbookPage: false,
    });
    expect(conversationCheckPageCap(prose(200), false, {})).toEqual({
      pageCap: CONVERSATION_CHECK_PAGE_SENTENCES,
      isWorkbookPage: false,
    });
    expect(conversationCheckPageCap(prose(3), true, { checkFirstDraw: 1 })).toEqual({
      pageCap: 3,
      isWorkbookPage: false,
    });
    expect(conversationCheckPageCap(prose(10), true, {})).toEqual({
      pageCap: 3,
      isWorkbookPage: false,
    });
    expect(conversationCheckPageCap(prose(200), true, { checkFirstDraw: 2 })).toEqual({
      pageCap: 2,
      isWorkbookPage: false,
    });
    expect(conversationCheckPageCap(prose(200), true, { checkFirstDraw: 200 })).toEqual({
      pageCap: CONVERSATION_CHECK_PAGE_SENTENCES,
      isWorkbookPage: false,
    });
    expect(conversationCheckPageCap(prose(200), true, { checkFirstDraw: Number.NaN })).toEqual({
      pageCap: DEFAULT_CHECK_FIRST_DRAW,
      isWorkbookPage: false,
    });
    const wbRows = [
      { cell: "Sheet1!B2" },
      { cell: "Sheet1!C2" },
      { cell: "Sheet1!D2" },
      { cell: "Sheet1!E2" },
      { cell: "Sheet1!B3" },
      { cell: "Sheet1!C3" },
    ];
    expect(conversationCheckPageCap(wbRows, true, {})).toEqual({
      pageCap: 4,
      isWorkbookPage: true,
    });
  });

  describe.each([false, true])("conversation files %s", (convFiles) => {
    beforeEach(() => {
      activeConvFiles = convFiles;
    });

    // Case 1: 200-sentence Note -> page 1 holds 3, later pages hold 10, first marks land right when page 1 is reported, and every sentence ends marked.
    // protects=Case 1 of #4036 (200-sentence Note conversation Check); fails_when=page 1 exceeds 3, later pages exceed 10, or marks wait until page 2
    it("Case 1: hands 3 on page 1, 10 on later pages, lands page 1 marks immediately, and finishes all 200 sentences", async () => {
      const page1Reported = gate();
      const resumePage2 = gate();
      const pageSizes: number[] = [];

      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        pageSizes.push(first.sentences.length);
        const after1 = await reportSupported(agent, mindId, first.task, first.sentences, cites);
        page1Reported.reached();
        await resumePage2.shut;

        let task = after1.task ?? "";
        let sentences = after1.sentences ?? [];
        while (sentences.length > 0) {
          pageSizes.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Checked all 200." };
      });

      const sentences = Array.from({ length: 200 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        await ctx.core.askInNote({ mindId: ctx.mindId, words: "Check this Note." });
        await page1Reported.at;

        const mid = await ctx.counts();
        expect(mid.supported).toBe(DEFAULT_CHECK_FIRST_DRAW);
        expect(mid.notChecked).toBe(200 - DEFAULT_CHECK_FIRST_DRAW);
        await expect
          .poll(() =>
            ctx.turns.some(
              (t) =>
                t.doing?.kind === "checking" &&
                t.doing.done === DEFAULT_CHECK_FIRST_DRAW &&
                t.doing.total === 200,
            ),
          )
          .toBe(true);

        resumePage2.open();
        const end = await ctx.ended(1, 60_000);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(pageSizes).toEqual([3, ...Array(19).fill(10), 7]);

        const final = await ctx.counts();
        expect(final.supported).toBe(200);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 90_000);

    // Case 2: 3 sentences or fewer (ONE_TURN_NOTE_MAX_SENTENCES) -> one page, one turn, even if checkFirstDraw is below 3.
    // protects=Case 2 of #4036 (<=3 sentences stay single-page single-turn even when checkFirstDraw=1); fails_when=a 1-3 sentence Note splits into two pages
    it("Case 2: checks a Note of 3 sentences or fewer in one page and one turn even with checkFirstDraw=1", async () => {
      for (const total of [1, 2, ONE_TURN_NOTE_MAX_SENTENCES]) {
        const pageSizes: number[] = [];
        const run = makeRunner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          pageSizes.push(first.sentences.length);
          const rep = await reportSupported(agent, mindId, first.task, first.sentences, cites);
          expect(rep.sentences ?? []).toEqual([]);
          return { kind: "finished", reply: `Checked ${total}.` };
        });
        const sentences = Array.from({ length: total }, (_, i) => sentenceEn(i + 1));
        const ctx = await setupConversationNote(run.adapter, {
          sentences,
          extraAdapters: { checkFirstDraw: 1 },
        });
        try {
          await ctx.core.askInNote({ mindId: ctx.mindId, words: "Check this Note." });
          const end = await ctx.ended(1);
          expect(run.failure()).toBeNull();
          expect(end?.state).toBe("landed");
          expect(run.runs).toHaveLength(1);
          expect(pageSizes).toEqual([total]);
          const final = await ctx.counts();
          expect(final.supported).toBe(total);
          expect(final.notChecked).toBe(0);
        } finally {
          ctx.cleanup();
        }
      }
    }, 60_000);

    // Case 3: 4 to 10 sentences -> page 1 holds 3, page 2 holds the rest.
    // protects=Case 3 of #4036 (4-10 sentence Notes take 3 then the rest); fails_when=a 4-10 sentence Note arrives all on page 1 or drops sentences on page 2
    it("Case 3: hands 3 on page 1 and the rest on page 2 for Notes of 4, 7, and 10 sentences", async () => {
      for (const total of [4, 7, 10]) {
        const pageSizes: number[] = [];
        const run = makeRunner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          let task = first.task;
          let sentences = first.sentences;
          while (sentences.length > 0) {
            pageSizes.push(sentences.length);
            const next = await reportSupported(agent, mindId, task, sentences, cites);
            task = next.task ?? "";
            sentences = next.sentences ?? [];
          }
          return { kind: "finished", reply: `Checked ${total}.` };
        });
        const sentences = Array.from({ length: total }, (_, i) => sentenceEn(i + 1));
        const ctx = await setupConversationNote(run.adapter, { sentences });
        try {
          await ctx.core.askInNote({ mindId: ctx.mindId, words: "Check this Note." });
          const end = await ctx.ended(1);
          expect(run.failure()).toBeNull();
          expect(end?.state).toBe("landed");
          expect(pageSizes).toEqual([3, total - 3]);
          const final = await ctx.counts();
          expect(final.supported).toBe(total);
          expect(final.notChecked).toBe(0);
        } finally {
          ctx.cleanup();
        }
      }
    }, 60_000);

    // Case 4: preloaded check data inside the request carries the small first page (3, not 90) and keeps next-page guidance.
    // protects=Case 4 of #4036 (preloaded offer on antigravity holds 3 sentences and still instructs reporting to receive the next page); fails_when=preloaded offer sends 90 sentences or drops next-page guidance
    it("Case 4: puts the small first page (3, not 90) in <preloaded-check-data> with next-page guidance intact", async () => {
      let preloaded: DrawnTaskResult | null = null;
      let promptSeen = "";
      const pageSizes: number[] = [];
      let checkMindCalls = 0;

      const run = makeRunner(async (agent, request) => {
        promptSeen = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        preloaded = extractPreloadedOffer(promptSeen);
        expect(preloaded).not.toBeNull();
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        let task = preloaded?.task ?? "";
        let sentences = preloaded?.sentences ?? [];
        while (sentences.length > 0) {
          pageSizes.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Preloaded check done." };
      });

      const sentences = Array.from({ length: 120 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, {
        sentences,
        client: "antigravity",
      });
      const offActivity = ctx.core.on("agents.activity", (ev) => {
        if (ev.tool === "check_mind_yourself") checkMindCalls += 1;
      });
      try {
        await ctx.core.askInNote({
          mindId: ctx.mindId,
          pairingId: ctx.pairingId,
          words: "Check this note against the documents.",
        });
        const end = await ctx.ended(1, 60_000);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(preloaded).not.toBeNull();
        const offer = preloaded as unknown as DrawnTaskResult;
        expect(offer.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
        expect(offer.left).toBe(120 - DEFAULT_CHECK_FIRST_DRAW);
        expect(offer.passages?.length ?? 0).toBeGreaterThan(0);
        expect(offer.how).toContain("report_check");
        expect(offer.how).toContain("Its result gives the note's next sentences");
        expect(offer.how).toContain("until it gives none");
        expect(promptSeen).toContain("pass your results to report_check with mindId and task");
        expect(pageSizes[0]).toBe(DEFAULT_CHECK_FIRST_DRAW);
        expect(pageSizes[1]).toBeGreaterThan(DEFAULT_CHECK_FIRST_DRAW);
        expect(pageSizes.reduce((a, b) => a + b, 0)).toBe(120);
        expect(checkMindCalls).toBe(1);
        const final = await ctx.counts();
        expect(final.supported).toBe(120);
        expect(final.notChecked).toBe(0);
      } finally {
        offActivity();
        ctx.cleanup();
      }
    }, 90_000);

    // Case 5: check_mind_yourself with again: true after page 1 returns the same 3 sentences, never a fresh large page.
    // protects=Case 5 of #4036 (again: true returns the same 3 sentences after page 1 both before reporting and in a fresh turn); fails_when=again: true returns 90 sentences
    it("Case 5: returns the same 3 sentences on check_mind_yourself({ again: true }) after page 1, never a fresh large page", async () => {
      let turn = 0;
      let firstTexts: string[] = [];
      let sameTurnAgainTexts: string[] = [];
      let freshTurnAgainTexts: string[] = [];

      const run = makeRunner(async (agent, request) => {
        turn += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        if (turn === 1) {
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          firstTexts = first.sentences.map((s) => s.text);
          const againSameTurn = structured<DrawnTaskResult>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId, again: true },
            }),
          );
          sameTurnAgainTexts = againSameTurn.sentences.map((s) => s.text);
          await reportSupported(agent, mindId, againSameTurn.task, againSameTurn.sentences, cites);
          return { kind: "finished", reply: "Reported page 1." };
        }
        const againFresh = structured<DrawnTaskResult>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, again: true },
          }),
        );
        freshTurnAgainTexts = againFresh.sentences.map((s) => s.text);
        await reportSupported(agent, mindId, againFresh.task, againFresh.sentences, cites);
        return { kind: "finished", reply: "Drew again page 1." };
      });

      const sentences = Array.from({ length: 20 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        const start = await ctx.core.askInNote({ mindId: ctx.mindId, words: "Check this Note." });
        expect((await ctx.ended(1))?.state).toBe("landed");
        expect(firstTexts).toEqual([sentenceEn(1), sentenceEn(2), sentenceEn(3)]);
        expect(sameTurnAgainTexts).toEqual(firstTexts);
        expect((await ctx.counts()).supported).toBe(3);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Check every sentence again.",
          purpose: { kind: "check", again: true },
        });
        expect((await ctx.ended(2))?.state).toBe("landed");
        expect(run.failure()).toBeNull();
        expect(freshTurnAgainTexts).toEqual(firstTexts);
      } finally {
        ctx.cleanup();
      }
    }, 60_000);

    // Case 6: a Check that is stopped or hits its time limit after page 1 keeps page 1's marks.
    // protects=Case 6 of #4036 (Stop and time-limit after page 1 preserve page 1's 3 marks); fails_when=stopping or timing out rolls back page 1 marks
    it("Case 6: keeps page 1's 3 marks when stopped or hitting its time limit after page 1", async () => {
      for (const mode of ["stop", "timeout"] as const) {
        const page1Done = gate();
        const run = makeRunner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          expect(first.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
          await reportSupported(agent, mindId, first.task, first.sentences, cites);
          if (mode === "timeout") {
            return { kind: "failed", reason: "timeout" };
          }
          page1Done.reached();
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "failed", reason: "other" };
        });

        const sentences = Array.from({ length: 20 }, (_, i) => sentenceEn(i + 1));
        const ctx = await setupConversationNote(run.adapter, { sentences });
        try {
          const start = await ctx.core.askInNote({ mindId: ctx.mindId, words: "Check this Note." });
          if (mode === "stop") {
            await page1Done.at;
            await ctx.core.stopInNote(convOf(start));
            expect((await ctx.ended(1))?.state).toBe("stopped");
          } else {
            const end = await ctx.ended(1);
            expect(end?.state).toBe("landed");
            expect(end?.problem).toBe("timeout");
          }
          expect(run.failure()).toBeNull();
          const view = await ctx.counts();
          expect(view.supported).toBe(DEFAULT_CHECK_FIRST_DRAW);
          expect(view.notChecked).toBe(20 - DEFAULT_CHECK_FIRST_DRAW);
        } finally {
          ctx.cleanup();
        }
      }
    }, 60_000);

    // Case 7: a second Check after an edit hands only waiting sentences; 3 or fewer waiting finishes in one turn.
    // protects=Case 7 of #4036 (second Check after edit hands only waiting sentences and <=3 waiting is one turn); fails_when=already-checked sentences are redrawn or 2 waiting sentences split into two pages
    it("Case 7: hands only waiting sentences on a second Check after an edit, finishing <=3 waiting in one turn", async () => {
      const edited1 = "Harbour crossing 201 carried 10,201 passengers in 2025.";
      const edited2 = "Harbour crossing 202 carried 10,202 passengers in 2025.";
      const added3 = "Harbour crossing 203 carried 10,203 passengers in 2025.";
      let turn = 0;
      const turn2Pages: string[][] = [];

      const run = makeRunner(async (agent, request) => {
        turn += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        let task = first.task;
        let sentences = first.sentences;
        while (sentences.length > 0) {
          if (turn === 2) turn2Pages.push(sentences.map((s) => s.text));
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: `Turn ${turn} checked.` };
      });

      const sentences = Array.from({ length: 12 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, {
        sentences,
        extraReportLines: [edited1, edited2, added3],
        extraAdapters: { checkFirstDraw: 2 },
      });
      try {
        const start = await ctx.core.askInNote({ mindId: ctx.mindId, words: "Check this Note." });
        expect((await ctx.ended(1))?.state).toBe("landed");
        expect((await ctx.counts()).supported).toBe(12);

        editMind(ctx.mindClient, (blocks) => {
          const next = [...blocks];
          next[1] = note(edited1);
          next[7] = note(edited2);
          next.push(note(added3));
          return next;
        });
        await ctx.mindClient.settled();

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Check this Note.",
        });
        expect((await ctx.ended(2))?.state).toBe("landed");
        expect(run.failure()).toBeNull();
        expect(turn2Pages).toEqual([[edited1, edited2, added3]]);
        const final = await ctx.counts();
        expect(final.supported).toBe(13);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 60_000);

    // Case 8: workbook cells AND a too-long sentence on page 1 -> sheets and framing still arrive with the first page they are needed on.
    // protects=Case 8 of #4036 (workbook sheets + row alignment on page 1, and framing arriving across too-long retry on page 1 and page 2); fails_when=page 1 splits a workbook row, omits sheets, drops framing after too-long retry, or jumps to 90 after too-long
    it("Case 8: delivers sheets and framing on the first page they are needed for workbook cells and a too-long sentence on page 1", async () => {
      // Part A: workbook cells in a Note conversation (row 1 has 4 typed cells straddling checkFirstDraw=3).
      {
        const sources = await createSourceFolder();
        const wb = new WorkbookBuilder();
        const sheet = wb
          .sheet("Schedule")
          .text("A1", "Terminal")
          .text("B1", "Revenue")
          .text("C1", "Cargo")
          .text("D1", "Berths")
          .text("E1", "Crew");
        const ledgerLines = ["# Terminal Ledger", ""];
        for (let i = 1; i <= 6; i += 1) {
          const r = i + 1;
          sheet
            .text(`A${r}`, `Terminal T0${i}`)
            .number(`B${r}`, 10 + i)
            .number(`C${r}`, 200 + i)
            .number(`D${r}`, 3 + i)
            .number(`E${r}`, 80 + i);
          ledgerLines.push(
            `Terminal T0${i}: revenue ${10 + i}, cargo ${200 + i}, berths ${3 + i}, crew ${80 + i}.`,
          );
        }
        wb.sheet("Cover_Units")
          .text("A1", "Northwind Schedule 2026")
          .text("A2", "Units: USD millions; metric tons; berths; crew.");
        const wbBytes = wb.xlsx();
        const [ledgerPath, wbPath] = await Promise.all([
          writeSourceFile(sources, "Ledger.md", `${ledgerLines.join("\n")}\n`),
          writeSourceFile(sources, "Schedule.xlsx", wbBytes),
        ]);

        const pages: { cells: string[]; sheets: string[] }[] = [];
        let wbMindId = "";
        const run = makeRunner(async (agent, request) => {
          const convDir = filesFolderOf(request);
          const handPath = convDir
            ? await writeSourceFile(await realpath(convDir), "Schedule.xlsx", wbBytes)
            : wbPath;
          const handed = await called(agent, "hand_over_file", { path: handPath });
          expect(handed.refused).toBe(false);
          wbMindId = (handed.given as { mindId: string }).mindId;
          const { page: first } = await drawPastRuleParts(async (task) =>
            structured<DrawnTaskResult>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: wbMindId, ...(task && { task }) },
              }),
            ),
          );
          let task = first.task;
          let sentences = first.sentences;
          let sheets = first.sheets ?? [];
          while (sentences.length > 0) {
            pages.push({
              cells: sentences.flatMap((s) => (s.cell ? [s.cell] : [])),
              sheets,
            });
            const rep = structured<ReportResult>(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: wbMindId,
                  task,
                  results: sentences.map((s) =>
                    s.cell
                      ? { n: s.n, verdict: "not found" }
                      : { n: s.n, verdict: "nothing to check" },
                  ),
                },
              }),
            );
            task = rep.task ?? "";
            sentences = rep.sentences ?? [];
            sheets = rep.sheets ?? [];
          }
          return { kind: "finished", reply: "Workbook checked." };
        });

        const wbAdapters = convFiles
          ? await (async () => {
              const base = await ownAiWithFiles(run.adapter, true);
              const baseFolder = base.ownAi.folder;
              return {
                ...base,
                ownAi: {
                  ...base.ownAi,
                  ...(baseFolder && {
                    folder: async (key: string) => {
                      const dir = await baseFolder(key);
                      return dir ? realpath(dir) : null;
                    },
                  }),
                },
              };
            })()
          : { ownAi: { ...run.adapter, folder: async () => sources } };
        const { core } = await startAgentsCore(
          checkingModel({}, []),
          { ...wbAdapters, canvasFiles: createCanvasFiles(join(sources, "canvases")) },
          { modelSetUp: false },
        );
        const [ledgerDoc] = await addAndProcess(core, [ledgerPath]);
        if (!ledgerDoc) throw new Error("Missing ledger doc");
        const folder = await core.createLibraryGroup({ name: "Terminals", description: "" });
        await core.assignDocumentGroup(ledgerDoc.id, folder.id);
        await core.setAgentsEnabled(true);
        const connected = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        const noteMind = await core.createMind({ title: "Workbook chat", folderId: folder.id });
        const ends: string[] = [];
        core.on("agents.noteTurn", (ev) => {
          if (ev.state !== "working") ends.push(ev.state);
        });

        await core.askInNote({
          mindId: noteMind.id,
          pairingId: connected.pairing.id,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
        expect(run.failure()).toBeNull();
        expect(ends[0]).toBe("landed");
        expect(pages.length).toBe(2);
        // Row 1 (4 cells B2..E2) stays whole on page 1 instead of splitting at 3, with sheets attached.
        expect(pages[0]?.cells).toHaveLength(4);
        expect(new Set(pages[0]?.cells.map((c) => workbookRowKeyOf(c)))).toEqual(
          new Set(["Schedule!2"]),
        );
        expect(pages[0]?.sheets.join("\n")).toContain("Cover_Units");
        expect(pages[1]?.cells.length).toBeGreaterThanOrEqual(20);
        // No row is ever split across pages.
        const seenRows = new Set<string>();
        for (const p of pages) {
          const pageRows = new Set(
            p.cells.map((c) => workbookRowKeyOf(c)).filter((r): r is string => r !== null),
          );
          for (const row of pageRows) {
            expect(seenRows.has(row)).toBe(false);
            seenRows.add(row);
          }
        }
        const wbView = await noteCheckView(core, wbMindId);
        wbView.client.doc.destroy();
        expect(wbView.health.unexamined.length + wbView.health.unchecked.length).toBe(0);
      }

      // Part B: too-long sentence on page 1 keeps page 1 at 3 normal sentences and delivers framing
      // headings on the first page each section's sentences appear on.
      {
        const tooLong = `Harbour log ${"detailed berth inspection record ".repeat(2_200)}end.`;
        expect(tooLong.length).toBeGreaterThan(60_000);
        const pages: { sentences: DrawnSentence[]; frames: string[] }[] = [];

        const run = makeRunner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          let task = first.task;
          let sentences = first.sentences;
          let frames = (first.frames ?? []).map((f) => f.heading ?? "");
          while (sentences.length > 0) {
            pages.push({ sentences, frames });
            const next = await reportSupported(
              agent,
              mindId,
              task,
              sentences,
              cites,
              new Set(["North Berths (2025 figures)", "South Berths (2025 figures)"]),
            );
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            frames = (next.frames ?? []).map((f) => f.heading ?? "");
          }
          return { kind: "finished", reply: "Framed too-long check done." };
        });

        const normal = Array.from({ length: 10 }, (_, i) => sentenceEn(i + 1));
        const ctx = await setupConversationNote(run.adapter, { sentences: normal });
        try {
          writeMind(ctx.mindClient, [
            heading(1, "North Berths (2025 figures)"),
            note(tooLong),
            ...normal.slice(0, 5).map((s) => note(s)),
            heading(1, "South Berths (2025 figures)"),
            ...normal.slice(5).map((s) => note(s)),
          ]);
          await ctx.mindClient.settled();

          await ctx.core.askInNote({ mindId: ctx.mindId, words: "Check this Note." });
          expect((await ctx.ended(1))?.state).toBe("landed");
          expect(run.failure()).toBeNull();
          expect(pages.map((p) => p.sentences.length)).toEqual([3, 9]);
          expect(pages.flatMap((page) => page.sentences.map((line) => line.text))).toEqual(
            expect.arrayContaining(["North Berths (2025 figures)", "South Berths (2025 figures)"]),
          );
          expect(pages[0]?.frames.join("\n")).toContain("North Berths (2025 figures)");
          expect(pages[0]?.frames.join("\n")).not.toContain("South Berths (2025 figures)");
          expect(pages[1]?.frames.join("\n")).toContain("South Berths (2025 figures)");

          const final = await ctx.counts();
          expect(final.supported).toBe(10);
          expect(final.cantCheck).toBe(1);
          expect(
            final.marks.filter(
              (m) => m.check.state === "not-checked" && m.check.reason === "too-long",
            ),
          ).toHaveLength(1);
        } finally {
          ctx.cleanup();
        }
      }
    }, 90_000);

    // Case 9: one-sentence Check and a file's Check are unchanged.
    // protects=Case 9 of #4036 (single-sentence checkSentences and file checkItem behave identically to main); fails_when=conversation first-draw affects checkSentences or file Check
    it("Case 9: leaves a one-sentence Check and a file's Check unchanged", async () => {
      const singleSeen: number[] = [];
      const fileBatchSizes: number[] = [];

      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (request.prompt.includes("Check on one sentence")) {
          singleSeen.push(first.sentences.length);
          await reportSupported(agent, mindId, first.task, first.sentences, cites);
          return { kind: "finished", reply: "" };
        }
        let task = first.task;
        let sentences = first.sentences;
        while (sentences.length > 0) {
          fileBatchSizes.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "" };
      });

      const sentences = Array.from({ length: 15 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        const blocks = ctx.mindClient.blocks.toArray();
        const targetId = String(
          (blocks[4] as { getAttribute(k: string): unknown })?.getAttribute("id"),
        );
        const singleRes = await ctx.core.checkSentences({
          requestId: "req-single-case9",
          mindId: ctx.mindId,
          from: { blockId: targetId, offset: 0 },
          to: { blockId: targetId, offset: sentenceEn(5).length },
          action: "check-against-documents",
        });
        expect(singleRes).toMatchObject({ kind: "checked", checked: 1 });
        expect(singleSeen).toEqual([1]);

        const sources = await createSourceFolder();
        const fileContent = sentences.join("\n\n");
        const [fileDoc] = await addAndProcess(ctx.core, [
          await writeSourceFile(sources, "Check-Target.md", fileContent),
        ]);
        if (!fileDoc) throw new Error("Missing file doc");
        await ctx.core.assignDocumentGroup(fileDoc.id, ctx.folderId);

        const fileEnded = new Promise<OwnAiCheckEnd>((resolve) => {
          const off = ctx.core.on("agents.ownCheck", (ev) => {
            off();
            resolve(ev);
          });
        });
        const started = await ctx.core.checkItem({
          item: { kind: "file", documentId: fileDoc.id, contentHash: fileDoc.contentHash },
        });
        expect(started.kind).toBe("own-ai");
        const end = await fileEnded;
        expect(run.failure()).toBeNull();
        expect(end.outcome).toBe("landed");
        // Sealed background file Check keeps its own draws: 3 then 10 then 2 (never conversation's 90).
        expect(fileBatchSizes).toEqual([3, 10, 2]);
      } finally {
        ctx.cleanup();
      }
    }, 60_000);

    // Case 10: Chinese interface behaves the same.
    // protects=Case 10 of #4036 (zh-CN Note conversation Check draws 3 on page 1, lands first 3 marks immediately, then draws remaining up to 90); fails_when=zh-CN diverges in page sizing or mark landing
    it("Case 10: behaves the same in the Chinese interface", async () => {
      const page1Reported = gate();
      const resumePage2 = gate();
      const pageSizes: number[] = [];

      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        pageSizes.push(first.sentences.length);
        const after1 = await reportSupported(agent, mindId, first.task, first.sentences, cites);
        page1Reported.reached();
        await resumePage2.shut;

        let task = after1.task ?? "";
        let sentences = after1.sentences ?? [];
        while (sentences.length > 0) {
          pageSizes.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "已完成全部20句核查。" };
      });

      const sentences = Array.from({ length: 20 }, (_, i) => sentenceZh(i + 1));
      const ctx = await setupConversationNote(run.adapter, {
        sentences,
        language: "zh-CN",
        title: "港口航线笔记",
        docTitle: "港口航线报告",
      });
      try {
        await ctx.core.askInNote({ mindId: ctx.mindId, words: "核对这篇笔记。" });
        await page1Reported.at;

        const mid = await ctx.counts();
        expect(mid.supported).toBe(DEFAULT_CHECK_FIRST_DRAW);
        expect(mid.notChecked).toBe(17);

        resumePage2.open();
        const end = await ctx.ended(1);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(pageSizes).toEqual([3, 10, 7]);

        const final = await ctx.counts();
        expect(final.supported).toBe(20);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 60_000);

    // Ruling 2: a question turn about sentence 40 of a 40-sentence Note passes `only` with sentence 40's text, reaches it at once, and lands only 1 mark.
    // protects=question turn about sentence 40 uses only to reach sentence 40 on page 1 without marking unrelated sentences (#4036); fails_when=sentence 40 is not returned alone or unrelated sentences are marked
    it("hands just sentence 40 on a question turn with only and lands one mark", async () => {
      let page1Count = 0;
      let foundForty = false;
      let handedAfter: number | undefined;

      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, only: [sentenceEn(40)] },
          }),
        );
        page1Count = first.sentences.length;
        const target = first.sentences.find((s) => s.text === sentenceEn(40));
        foundForty = target !== undefined;
        if (target) {
          const reported = await reportSupported(agent, mindId, first.task, [target], cites);
          handedAfter = reported.sentences?.length;
        }
        return { kind: "finished", reply: "Yes, crossing 40 carried 10,040 passengers." };
      });

      const sentences = Array.from({ length: 40 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Is the passenger figure for crossing 40 right?",
        });
        const end = await ctx.ended(1);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(page1Count).toBe(1);
        expect(foundForty).toBe(true);
        expect(handedAfter).toBeUndefined();
        const final = await ctx.counts();
        expect(final.supported).toBe(1);
        expect(final.stateNotChecked).toBe(39);
        expect(final.wholeCheck).toBe(false);
      } finally {
        ctx.cleanup();
      }
    }, 60_000);

    // Ruling 1 & 2: AI writes at paragraph 40 with check-as-it-lands on, then checks its own sentence -> it is on page 1.
    // protects=AI checking its own write at paragraph 40 with checkAssistantWrites on gets up to 90 so the new sentence sits on page 1 (#4036); fails_when=write turn gets capped at 3
    it("keeps the AI's new sentence at paragraph 40 on page 1 when checking its own write", async () => {
      const addedLine = sentenceEn(41);
      const writeApplied = gate();
      let applyProposed: (() => Promise<void>) | null = null;
      let page1Count = 0;
      let foundAdded = false;

      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        const prop = structured<{ status?: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: read.version,
              changes: [{ paragraph: "¶40+", text: addedLine }],
            },
          }),
        );
        expect(prop.status).toBe("applied");
        await applyProposed?.();
        await writeApplied.shut;
        const drawn = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        page1Count = drawn.sentences.length;
        const target = drawn.sentences.find((s) => s.text === addedLine);
        foundAdded = target !== undefined;
        if (target) {
          await reportSupported(agent, mindId, drawn.task, [target], cites);
        }
        return { kind: "finished", reply: "Added crossing 41 and checked it." };
      });

      const sentences = Array.from({ length: 40 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, {
        sentences,
        extraReportLines: [addedLine],
      });
      try {
        await ctx.core.updateSettings({ user: { checkAssistantWrites: true } });
        applyProposed = async () => {
          await expect
            .poll(() => ctx.turns.findLast((t) => t.applied.length > 0), { timeout: 5_000 })
            .toBeDefined();
          const turnWithApplied = ctx.turns.findLast((t) => t.applied.length > 0);
          if (turnWithApplied) {
            await ctx.core.applyAskedChanges({
              answerId: turnWithApplied.turnId,
              mindId: ctx.mindId,
              requests: turnWithApplied.applied.map((each) => each.request),
            });
          }
          writeApplied.open();
        };
        await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Add crossing 41 from the Harbour Report.",
        });
        const end = await ctx.ended(1);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(page1Count).toBe(41);
        expect(foundAdded).toBe(true);
        const final = await ctx.counts();
        expect(final.supported).toBe(1);
        expect(final.notChecked).toBe(40);
      } finally {
        ctx.cleanup();
      }
    }, 60_000);

    // Follow-up Case 1: Check request stopped after page 1; next Check request in the same conversation gets first page 3, then up to 90.
    // protects=stopping a Check after page 1 does not suppress the small first page on the next Check request in the same conversation (#4036); fails_when=a later Check request after Stop hands up to 90 on page 1
    it("Follow-up Case 1: hands 3 then up to 90 on the next Check request in the same conversation after Stop", async () => {
      const page1Done = gate();
      let turn = 0;
      const turn2Pages: number[] = [];

      const run = makeRunner(async (agent, request) => {
        turn += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (turn === 1) {
          expect(first.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
          await reportSupported(agent, mindId, first.task, first.sentences, cites);
          page1Done.reached();
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "failed", reason: "other" };
        }
        let task = first.task;
        let sentences = first.sentences;
        while (sentences.length > 0) {
          turn2Pages.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Finished after Stop." };
      });

      const sentences = Array.from({ length: 120 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        const start = await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        await page1Done.at;
        await ctx.core.stopInNote(convOf(start));
        expect((await ctx.ended(1))?.state).toBe("stopped");
        expect((await ctx.counts()).supported).toBe(3);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Check.",
          purpose: { kind: "check" },
        });
        expect((await ctx.ended(2, 60_000))?.state).toBe("landed");
        expect(run.failure()).toBeNull();
        expect(turn2Pages).toEqual([3, ...Array(11).fill(10), 4]);
        const final = await ctx.counts();
        expect(final.supported).toBe(120);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 90_000);

    // Follow-up Case 2: Check request ends by time limit with sentences left; next Check request in the same conversation gets first page 3.
    // protects=hitting the time limit after landing marks does not suppress the small first page on the next Check request (#4036); fails_when=a Check request after timeout hands all remaining sentences on page 1
    it("Follow-up Case 2: hands 3 on page 1 for the next Check request after a time-limit end", async () => {
      let turn = 0;
      const turn2Pages: number[] = [];

      const run = makeRunner(async (agent, request) => {
        turn += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (turn === 1) {
          expect(first.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
          await reportSupported(agent, mindId, first.task, first.sentences, cites);
          return { kind: "failed", reason: "timeout" };
        }
        let task = first.task;
        let sentences = first.sentences;
        while (sentences.length > 0) {
          turn2Pages.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Finished after timeout." };
      });

      const sentences = Array.from({ length: 20 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        const start = await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        const end1 = await ctx.ended(1);
        expect(end1?.state).toBe("landed");
        expect(end1?.problem).toBe("timeout");
        expect((await ctx.counts()).supported).toBe(3);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Check.",
          purpose: { kind: "check" },
        });
        expect((await ctx.ended(2))?.state).toBe("landed");
        expect(run.failure()).toBeNull();
        expect(turn2Pages).toEqual([3, 10, 4]);
        const final = await ctx.counts();
        expect(final.supported).toBe(20);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 60_000);

    // Follow-up Case 3: Stopped at 93 of 200; Check button finishes the rest; User adds 20; Check request in the conversation gets first page 3, then 17.
    // protects=stopping a conversation Check at 93/200 followed by the Check button finishing leaves no stale resuming state when 20 new sentences are added and checked (#4036); fails_when=all 20 new sentences arrive on page 1
    it("Follow-up Case 3: hands 3 then 17 when 20 sentences are added after a stopped Check is finished by the Check button", async () => {
      const after93 = gate();
      let convTurn = 0;
      const turn2Pages: number[] = [];

      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (request.prompt.includes("The User pressed Check")) {
          let task = first.task;
          let sentences = first.sentences;
          while (sentences.length > 0) {
            const next = await reportSupported(agent, mindId, task, sentences, cites);
            task = next.task ?? "";
            sentences = next.sentences ?? [];
          }
          return { kind: "finished", reply: "" };
        }
        convTurn += 1;
        if (convTurn === 1) {
          expect(first.sentences).toHaveLength(3);
          const after1 = await reportSupported(agent, mindId, first.task, first.sentences, cites);
          expect(after1.sentences).toHaveLength(10);
          await reportSupported(agent, mindId, after1.task ?? "", after1.sentences ?? [], cites);
          after93.reached();
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "failed", reason: "other" };
        }
        let task = first.task;
        let sentences = first.sentences;
        while (sentences.length > 0) {
          turn2Pages.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Checked 20 new sentences." };
      });

      const initial = Array.from({ length: 200 }, (_, i) => sentenceEn(i + 1));
      const added = Array.from({ length: 20 }, (_, i) => sentenceEn(201 + i));
      const ctx = await setupConversationNote(run.adapter, {
        sentences: initial,
        extraReportLines: added,
      });
      try {
        const start = await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        await after93.at;
        await ctx.core.stopInNote(convOf(start));
        expect((await ctx.ended(1, 60_000))?.state).toBe("stopped");
        expect((await ctx.counts()).supported).toBe(13);

        const beforeButton = ctx.checkEnds.length;
        const btn = await ctx.core.checkWithOwnAi(ctx.mindId);
        expect(btn.kind).toBe("started");
        await expect.poll(() => ctx.checkEnds.length, { timeout: 60_000 }).toBe(beforeButton + 1);
        expect(ctx.checkEnds[beforeButton]?.outcome).toBe("landed");
        expect((await ctx.counts()).supported).toBe(200);

        editMind(ctx.mindClient, (blocks) => [...blocks, ...added.map((s) => note(s))]);
        await ctx.mindClient.settled();

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Check.",
          purpose: { kind: "check" },
        });
        expect((await ctx.ended(2, 60_000))?.state).toBe("landed");
        expect(run.failure()).toBeNull();
        expect(turn2Pages).toEqual([3, 10, 7]);
        const final = await ctx.counts();
        expect(final.supported).toBe(220);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 120_000);

    // Follow-up Case 4: A Check request by its mark (purpose: check) in a later turn after 93 of 200 reported -> first page 3, then up to 90, then the rest (replaces #4390's "20 left on one page").
    // protects=a later Check request marked with purpose check after 93 of 200 reported gets first page 3 then 90 then 14 instead of 90 on page 1 (#4036); fails_when=marked later Check turn hands 90 on page 1
    it("Follow-up Case 4: hands 3 then up to 90 on a marked Check request after 93 of 200 reported", async () => {
      let turn = 0;
      let turn1Page1 = 0;
      let turn1Page2 = 0;
      const turn2Pages: number[] = [];

      const run = makeRunner(async (agent, request) => {
        turn += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (turn === 1) {
          turn1Page1 = first.sentences.length;
          const after1 = await reportSupported(agent, mindId, first.task, first.sentences, cites);
          const page2 = after1.sentences ?? [];
          turn1Page2 = page2.length;
          await reportSupported(agent, mindId, after1.task ?? "", page2, cites);
          return { kind: "finished", reply: "Reported first 93." };
        }
        let task = first.task;
        let sentences = first.sentences;
        while (sentences.length > 0) {
          turn2Pages.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Finished marked later Check." };
      });

      const sentences = Array.from({ length: 200 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        const start = await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        expect((await ctx.ended(1, 60_000))?.state).toBe("landed");
        expect(turn1Page1).toBe(3);
        expect(turn1Page2).toBe(10);
        expect((await ctx.counts()).supported).toBe(13);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Check.",
          purpose: { kind: "check" },
        });
        expect((await ctx.ended(2, 60_000))?.state).toBe("landed");
        expect(run.failure()).toBeNull();
        expect(turn2Pages).toEqual([3, ...Array(18).fill(10), 4]);
        const final = await ctx.counts();
        expect(final.supported).toBe(200);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 120_000);

    // Follow-up Case 4b: Typed "Carry on checking." after 93 of 200 reported (not marked purpose: check) keeps a full page of up to 90, pinning looksLikeWholeNoteCheck against accidental widening.
    // protects=typed "Carry on checking." without purpose check is not treated as a Check request and gets up to 90 on page 1 (#4036); fails_when=word matching widens to match carry-on phrases and shrinks page 1 to 3
    it("Follow-up Case 4b: keeps up to 90 on page 1 for typed 'Carry on checking.' after 93 of 200 reported", async () => {
      let turn = 0;
      let turn1Page1 = 0;
      let turn1Page2 = 0;
      const turn2Pages: number[] = [];

      const run = makeRunner(async (agent, request) => {
        turn += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const first = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (turn === 1) {
          turn1Page1 = first.sentences.length;
          const after1 = await reportSupported(agent, mindId, first.task, first.sentences, cites);
          const page2 = after1.sentences ?? [];
          turn1Page2 = page2.length;
          await reportSupported(agent, mindId, after1.task ?? "", page2, cites);
          return { kind: "finished", reply: "Reported first 93." };
        }
        let task = first.task;
        let sentences = first.sentences;
        while (sentences.length > 0) {
          turn2Pages.push(sentences.length);
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Carried on with full pages." };
      });

      const sentences = Array.from({ length: 200 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        const start = await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        expect((await ctx.ended(1, 60_000))?.state).toBe("landed");
        expect(turn1Page1).toBe(3);
        expect(turn1Page2).toBe(10);
        expect((await ctx.counts()).supported).toBe(13);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Carry on checking.",
        });
        expect((await ctx.ended(2, 60_000))?.state).toBe("landed");
        expect(run.failure()).toBeNull();
        expect(turn2Pages).toEqual([3, ...Array(18).fill(10), 4]);
        const final = await ctx.counts();
        expect(final.supported).toBe(200);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 120_000);

    // Follow-up Case 5: a question turn after a partial Check, and after a finished Check, gets up to 90 with the asked sentence on page 1.
    // protects=question turns after both a partial Check and a finished Check keep the 90-sentence page cap with sentence 40 on page 1 (#4036); fails_when=question turn after Check shrinks to 3
    it("Follow-up Case 5: hands up to 90 with the asked sentence on page 1 on a question turn after a partial or finished Check", async () => {
      let turn = 0;
      let partialQuestionCount = 0;
      let partialFoundForty = false;
      let finishedQuestionCount = 0;
      let finishedFoundForty = false;

      const run = makeRunner(async (agent, request) => {
        turn += 1;
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        if (turn === 1) {
          // Partial Check: report only page 1 (3 sentences) and stop early.
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          expect(first.sentences).toHaveLength(3);
          await reportSupported(agent, mindId, first.task, first.sentences, cites);
          return { kind: "finished", reply: "Checked first 3." };
        }
        if (turn === 2) {
          // Question turn after partial Check: `only` reaches sentence 40 alone without marking the rest.
          const drawn = structured<DrawnTaskResult>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId, only: [sentenceEn(40)] },
            }),
          );
          partialQuestionCount = drawn.sentences.length;
          const forty = drawn.sentences.find((s) => s.text === sentenceEn(40));
          partialFoundForty = forty !== undefined;
          if (forty) await reportSupported(agent, mindId, drawn.task, [forty], cites);
          return { kind: "finished", reply: "Yes, crossing 40 is right." };
        }
        if (turn === 3) {
          // Finish the whole Check (remaining 36 sentences).
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          let task = first.task;
          let sentences = first.sentences;
          while (sentences.length > 0) {
            const next = await reportSupported(agent, mindId, task, sentences, cites);
            task = next.task ?? "";
            sentences = next.sentences ?? [];
          }
          return { kind: "finished", reply: "Finished full Check." };
        }
        // Question turn after finished Check: `only` re-checks sentence 40 alone regardless of prior mark.
        const drawn = structured<DrawnTaskResult>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, only: [sentenceEn(40)] },
          }),
        );
        finishedQuestionCount = drawn.sentences.length;
        const forty = drawn.sentences.find((s) => s.text === sentenceEn(40));
        finishedFoundForty = forty !== undefined;
        if (forty) await reportSupported(agent, mindId, drawn.task, [forty], cites);
        return { kind: "finished", reply: "Crossing 40 still stands." };
      });

      const sentences = Array.from({ length: 40 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        const start = await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        expect((await ctx.ended(1))?.state).toBe("landed");
        expect((await ctx.counts()).supported).toBe(3);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Is the passenger figure for crossing 40 right?",
        });
        expect((await ctx.ended(2))?.state).toBe("landed");
        expect(partialQuestionCount).toBe(1);
        expect(partialFoundForty).toBe(true);
        expect((await ctx.counts()).supported).toBe(4);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Check.",
          purpose: { kind: "check" },
        });
        expect((await ctx.ended(3))?.state).toBe("landed");
        expect((await ctx.counts()).supported).toBe(40);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          conversationId: convOf(start),
          words: "Is the passenger figure for crossing 40 right?",
        });
        expect((await ctx.ended(4))?.state).toBe("landed");
        expect(run.failure()).toBeNull();
        expect(finishedQuestionCount).toBe(1);
        expect(finishedFoundForty).toBe(true);
        expect((await ctx.counts()).supported).toBe(40);
      } finally {
        ctx.cleanup();
      }
    }, 90_000);

    // Ruling 3: check_mind_yourself with again: true after the first report of a Check request returns the held page with the same numbers, never a fresh page of 3.
    // protects=again: true recovery call after reporting page 1 returns the full held page with identical sentence numbers (#4036); fails_when=again: true shrinks the held page to 3
    it("returns the held page with the same numbers on again: true after the first report of a Check request", async () => {
      let heldNumbers: number[] = [];
      let recoveredNumbers: number[] = [];
      let heldTexts: string[] = [];
      let recoveredTexts: string[] = [];

      const run = makeRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        const page1 = structured<DrawnTaskResult>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        expect(page1.sentences).toHaveLength(DEFAULT_CHECK_FIRST_DRAW);
        const after1 = await reportSupported(agent, mindId, page1.task, page1.sentences, cites);
        const heldPage = after1.sentences ?? [];
        heldNumbers = heldPage.map((s) => s.n);
        heldTexts = heldPage.map((s) => s.text);

        const recovered = structured<DrawnTaskResult>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, task: after1.task, again: true },
          }),
        );
        recoveredNumbers = recovered.sentences.map((s) => s.n);
        recoveredTexts = recovered.sentences.map((s) => s.text);

        let task = recovered.task;
        let sentences = recovered.sentences;
        while (sentences.length > 0) {
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Recovered held page and finished." };
      });

      const sentences = Array.from({ length: 120 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        await ctx.core.askInNote({ mindId: ctx.mindId, words: "Check this Note." });
        const end = await ctx.ended(1, 60_000);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(heldNumbers).toHaveLength(10);
        expect(heldNumbers[0]).toBe(4);
        expect(heldNumbers.at(-1)).toBe(13);
        expect(recoveredNumbers).toEqual(heldNumbers);
        expect(recoveredTexts).toEqual(heldTexts);
        const final = await ctx.counts();
        expect(final.supported).toBe(120);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 60_000);

    // protects=page 2 handed on by report_check after a preloaded offer with Passages carries Passages for its sentences when they fit the result bound so small Notes need zero extra searches (#4036); fails_when=page 2 arrives without Passages and forces a search for sentence 4
    it("carries Passages on page 2 handed by report_check after a preloaded offer so a 4-sentence Note finishes with zero searches", async () => {
      const docASentences = [
        "Harbour crossing 1 carried 10,001 passengers in 2025.",
        "Harbour crossing 2 carried 10,002 passengers in 2025.",
        "Harbour crossing 3 carried 10,003 passengers in 2025.",
      ];
      const docBSentence = "Solar roof inverters delivered 420 megawatt-hours during September.";
      let page1Passages: DrawnPassage[] = [];
      let page2Passages: DrawnPassage[] = [];
      let page2SentenceRefs: string[] = [];
      let page2Bytes = 0;

      const handleFor = (sentenceText: string, passages: readonly DrawnPassage[]): string => {
        for (const passage of passages) {
          const pattern = /(\[:[^\]]+\])\s*([^\n[]+)/g;
          let match = pattern.exec(passage.text);
          while (match) {
            if (match[2]?.includes(sentenceText.slice(0, 24))) return match[1] ?? "";
            match = pattern.exec(passage.text);
          }
        }
        throw new Error(`No handle found in given Passages for: ${sentenceText}`);
      };

      const run = makeRunner(async (agent, request) => {
        const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const preloaded = extractPreloadedOffer(prompt);
        if (!preloaded) throw new Error("Expected preloaded check offer");
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        expect(preloaded.sentences).toHaveLength(3);
        page1Passages = preloaded.passages ?? [];
        expect(page1Passages.length).toBeGreaterThan(0);

        const page1Results = preloaded.sentences.map((s) => ({
          n: s.n,
          verdict: "supported",
          cites: [handleFor(s.text, page1Passages)],
        }));
        const page2 = structured<ReportResult>(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId, task: preloaded.task, results: page1Results },
          }),
        );
        page2Bytes = Buffer.byteLength(JSON.stringify(page2));
        expect(page2.sentences).toHaveLength(1);
        page2Passages = page2.passages ?? [];
        page2SentenceRefs = page2.sentences?.[0]?.passages ?? [];

        const page2Results = (page2.sentences ?? []).map((s) => ({
          n: s.n,
          verdict: "supported",
          cites: [handleFor(s.text, page2Passages)],
        }));
        const done = structured<ReportResult>(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId, task: page2.task, results: page2Results },
          }),
        );
        expect(done.marked).toBe(1);
        expect(done.sentences).toBeUndefined();
        return { kind: "finished", reply: "Checked all 4 sentences from given Passages." };
      });

      const ctx = await setupConversationNote(run.adapter, {
        sentences: docASentences,
        client: "antigravity",
      });
      const toolsCalled: string[] = [];
      const offActivity = ctx.core.on("agents.activity", (ev) => {
        if (ev.tool) toolsCalled.push(ev.tool);
      });
      try {
        const sources = await createSourceFolder();
        const [docB] = await addAndProcess(ctx.core, [
          await writeSourceFile(sources, "Solar-Ledger.md", `# Solar Ledger\n\n${docBSentence}\n`),
        ]);
        if (!docB) throw new Error("Missing docB");
        await ctx.core.assignDocumentGroup(docB.id, ctx.folderId);
        editMind(ctx.mindClient, (blocks) => [...blocks, note(docBSentence)]);
        await ctx.mindClient.settled();

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          pairingId: ctx.pairingId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        const end = await ctx.ended(1, 30_000);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(page2Passages.length).toBeGreaterThan(0);
        expect(page2SentenceRefs.length).toBeGreaterThan(0);
        expect(page2Passages.some((p) => p.documentId === docB.id)).toBe(true);
        expect(page2Bytes).toBeLessThanOrEqual(10_000);
        expect(toolsCalled.filter((t) => t === "search" || t === "read_passages")).toEqual([]);
        const activity = await ctx.core.listAgentActivity(ctx.pairingId);
        expect(
          activity.some((row) => row.tool === "report_check" && row.documentIds.includes(docB.id)),
        ).toBe(true);
        const final = await ctx.counts();
        expect(final.supported).toBe(4);
        expect(final.notChecked).toBe(0);
      } finally {
        offActivity();
        ctx.cleanup();
      }
    }, 60_000);

    // Follow-up #7701785595 item 1: typed "Check this Note again." and "重新核对这篇笔记" get first page 3 on again: true while still attaching no preloaded check offer.
    // protects=typed recheck requests in EN and ZH get the small first page (3) when calling check_mind_yourself({ again: true }) without preloading a waiting-only offer on turn 1 (#4036); fails_when=typed recheck gets 90 on page 1 or attaches a preloaded offer
    it("hands 3 on page 1 for typed 'Check this Note again.' and '重新核对这篇笔记' with no preloaded offer", async () => {
      for (const cfg of [
        {
          lang: "en" as const,
          initialWords: "Check this Note.",
          recheckWords: "Check this Note again.",
          sentences: Array.from({ length: 12 }, (_, i) => sentenceEn(i + 1)),
          title: "Harbour crossings",
          docTitle: "Harbour-Report",
        },
        {
          lang: "zh-CN" as const,
          initialWords: "核对这篇笔记。",
          recheckWords: "重新核对这篇笔记",
          sentences: Array.from({ length: 12 }, (_, i) => sentenceZh(i + 1)),
          title: "港口航线笔记",
          docTitle: "港口航线报告",
        },
      ]) {
        let turn = 0;
        let recheckPreloaded: DrawnTaskResult | null = null;
        const recheckPages: number[] = [];

        const run = makeRunner(async (agent, request) => {
          turn += 1;
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
          const offered = extractPreloadedOffer(prompt);
          if (turn === 1) {
            expect(offered).not.toBeNull();
            let task = offered?.task ?? "";
            let sentences = offered?.sentences ?? [];
            while (sentences.length > 0) {
              const next = await reportSupported(agent, mindId, task, sentences, cites);
              task = next.task ?? "";
              sentences = next.sentences ?? [];
            }
            return { kind: "finished", reply: "Initial check done." };
          }
          recheckPreloaded = offered;
          let first = structured<DrawnTaskResult>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId, again: true },
            }),
          );
          for (let guard = 0; guard < 8 && first.sentences.length === 0 && first.more; guard += 1) {
            first = structured<DrawnTaskResult>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId, again: true, task: first.task },
              }),
            );
          }
          let task = first.task;
          let sentences = first.sentences;
          while (sentences.length > 0) {
            recheckPages.push(sentences.length);
            const next = await reportSupported(agent, mindId, task, sentences, cites);
            task = next.task ?? "";
            sentences = next.sentences ?? [];
          }
          return { kind: "finished", reply: "Recheck done." };
        });

        const ctx = await setupConversationNote(run.adapter, {
          sentences: cfg.sentences,
          client: "antigravity",
          language: cfg.lang,
          title: cfg.title,
          docTitle: cfg.docTitle,
        });
        try {
          const start = await ctx.core.askInNote({
            mindId: ctx.mindId,
            pairingId: ctx.pairingId,
            words: cfg.initialWords,
          });
          expect((await ctx.ended(1, 60_000))?.state).toBe("landed");
          expect((await ctx.counts()).supported).toBe(12);

          await ctx.core.askInNote({
            mindId: ctx.mindId,
            conversationId: convOf(start),
            pairingId: ctx.pairingId,
            words: cfg.recheckWords,
          });
          expect((await ctx.ended(2, 60_000))?.state).toBe("landed");
          expect(run.failure()).toBeNull();
          expect(recheckPreloaded).toBeNull();
          expect(recheckPages).toEqual([3, 9]);
          const final = await ctx.counts();
          expect(final.supported).toBe(12);
          expect(final.notChecked).toBe(0);
        } finally {
          ctx.cleanup();
        }
      }
    }, 120_000);

    // Follow-up #7713668823 item 2: after page 2 falls back to plain (Passages did not fit), page 3 tries Passages again and carries them when they fit.
    // protects=a plain fallback on one handed conversation Check page does not disable Passages on subsequent pages (#4036); fails_when=page 3 arrives without Passages after page 2 fell back to plain
    it("tries Passages again on page 3 after page 2 falls back to plain when Passages do not fit", async () => {
      const page1Lines = Array.from({ length: 3 }, (_, i) => sentenceEn(i + 1));
      const page2Lines = Array.from(
        { length: 10 },
        (_, i) => `Maritime corridor ${i + 1} moved ${20_000 + i} containers in 2025.`,
      );
      const page3Lines = [
        "Solar roof inverters delivered 420 megawatt-hours during September.",
        "Geothermal loop pumps operated 6,840 hours across the northern plant.",
      ];
      const seenPages: { sentences: number; passages: number | undefined; how: string }[] = [];
      let page3Passages: DrawnPassage[] = [];

      const run = makeRunner(async (agent, request) => {
        const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const preloaded = extractPreloadedOffer(prompt);
        if (!preloaded) throw new Error("Expected preloaded check offer");
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const cites = new Map<string, CiteValue>();
        seenPages.push({
          sentences: preloaded.sentences.length,
          passages: preloaded.passages?.length,
          how: preloaded.how ?? "",
        });

        let task = preloaded.task;
        let sentences = preloaded.sentences;
        while (sentences.length > 0) {
          const next = await reportSupported(agent, mindId, task, sentences, cites);
          if (next.sentences && next.sentences.length > 0) {
            seenPages.push({
              sentences: next.sentences.length,
              passages: next.passages?.length,
              how: next.how ?? "",
            });
            if (seenPages.length === 3) page3Passages = next.passages ?? [];
          }
          task = next.task ?? "";
          sentences = next.sentences ?? [];
        }
        return { kind: "finished", reply: "Checked all 15 sentences." };
      });

      const ctx = await setupConversationNote(run.adapter, {
        sentences: [...page1Lines, ...page2Lines, ...page3Lines],
        client: "goose",
      });
      try {
        const sources = await createSourceFolder();
        // Give each page-2 sentence its own large distinct Document so 10 sentences + Passages
        // exceed 32,000 bytes and fall back to plain, while page 3's 2 sentences carry Passages.
        const corridorFiles = await Promise.all(
          page2Lines.map((line, i) =>
            writeSourceFile(
              sources,
              `Corridor-${i + 1}.md`,
              `# Corridor ${i + 1}\n\n${line} ${`Registry note ${i + 1} records audited berth volumes. `.repeat(60)}\n`,
            ),
          ),
        );
        const solarFile = await writeSourceFile(
          sources,
          "Solar-Plant.md",
          `# Solar Plant\n\n${page3Lines.join("\n\n")}\n`,
        );
        const addedDocs = await addAndProcess(ctx.core, [...corridorFiles, solarFile]);
        const solarDoc = addedDocs.at(-1);
        if (!solarDoc) throw new Error("Missing solarDoc");
        for (const doc of addedDocs) await ctx.core.assignDocumentGroup(doc.id, ctx.folderId);

        await ctx.core.askInNote({
          mindId: ctx.mindId,
          pairingId: ctx.pairingId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        const end = await ctx.ended(1, 90_000);
        expect(run.failure()).toBeNull();
        expect(end?.state).toBe("landed");
        expect(seenPages.map((p) => p.sentences)).toEqual([3, 10, 2]);
        expect(seenPages[0]?.passages ?? 0).toBeGreaterThan(0);
        expect(seenPages[1]?.passages).toBeUndefined();
        expect(seenPages[1]?.how).not.toContain("from this task's `passages`");
        expect(seenPages[2]?.passages ?? 0).toBeGreaterThan(0);
        expect(seenPages[2]?.how).toContain("from this task's `passages`");
        expect(page3Passages.some((p) => p.documentId === solarDoc.id)).toBe(true);
        const final = await ctx.counts();
        expect(final.supported).toBe(15);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 120_000);

    // Follow-up #7713668823 item 4: a first page with Passages also carries its reference list (both background file Check page 1 and handed conversation page with Passages + bound accounting).
    // protects=a first page with Passages also carries its reference list and respects the result bound when references and Passages share a page (#4036); fails_when=references are dropped from a Passage-bearing page or overflow the bound
    it("carries the reference list alongside Passages on a file Check's first Passage page and keeps bound accounting intact", async () => {
      // Part A: background file Check page 1 carries both Passages and references.
      {
        let page1Passages = 0;
        let page1Refs: string[] = [];
        const run = makeRunner(async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          page1Passages = first.passages?.length ?? 0;
          page1Refs = (first.references ?? []).map((r) => r.text);
          let task = first.task;
          let sentences = first.sentences;
          let refs = first.references;
          while (sentences.length > 0) {
            const results = [];
            for (const s of sentences) {
              results.push(
                s.text === "References"
                  ? { n: s.n, verdict: "nothing to check", cites: [] }
                  : {
                      n: s.n,
                      verdict: "supported",
                      cites: [await citeFor(agent, s.text, cites)],
                    },
              );
            }
            const next = structured<ReportResult>(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task,
                  results,
                  ...(refs && { references: reader(refs) }),
                },
              }),
            );
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            refs = next.references;
          }
          return { kind: "finished", reply: "" };
        });

        const prose = Array.from({ length: 4 }, (_, i) => sentenceEn(i + 1));
        const ctx = await setupConversationNote(run.adapter, { sentences: prose });
        try {
          const sources = await createSourceFolder();
          const fileMd = [
            "# Harbour report",
            ...prose,
            "# References",
            ALDRIDGE,
            BHATIA,
            COLE,
          ].join("\n\n");
          const [fileDoc] = await addAndProcess(ctx.core, [
            await writeSourceFile(sources, "Referenced-Report.md", `${fileMd}\n`),
          ]);
          if (!fileDoc) throw new Error("Missing fileDoc");
          await ctx.core.assignDocumentGroup(fileDoc.id, ctx.folderId);

          const done = new Promise<OwnAiCheckEnd>((resolve) => {
            const off = ctx.core.on("agents.ownCheck", (ev) => {
              off();
              resolve(ev);
            });
          });
          const started = await ctx.core.checkItem({
            item: { kind: "file", documentId: fileDoc.id, contentHash: fileDoc.contentHash },
          });
          expect(started.kind).toBe("own-ai");
          const end = await done;
          expect(run.failure()).toBeNull();
          expect(end.outcome).toBe("landed");
          expect(page1Passages).toBeGreaterThan(0);
          expect(page1Refs).toEqual([ALDRIDGE, BHATIA, COLE]);
          const fileClient = await connectToFileCheck(ctx.core, fileDoc.id);
          try {
            await fileClient.settled();
            expect(
              referencesLeftOutOf(readMind(fileClient), mindCheckOf(fileClient.doc)?.skipped ?? []),
            ).toBe(3);
          } finally {
            fileClient.doc.destroy();
          }
        } finally {
          ctx.cleanup();
        }
      }

      // Part B: handed-over file Note in conversation on Antigravity carries both Passages and
      // references on the first live-share page, within ANTIGRAVITY_RESULT_BYTES.
      {
        let page2Passages = 0;
        let page2Refs: string[] = [];
        let page2Bytes = 0;

        const run = makeRunner(async (agent, request) => {
          const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
          const preloaded = extractPreloadedOffer(prompt);
          if (!preloaded) throw new Error("Expected preloaded check offer");
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          expect(preloaded.passages?.length ?? 0).toBeGreaterThan(0);

          const page1Results = [];
          for (const s of preloaded.sentences) {
            page1Results.push(
              s.text === "References"
                ? { n: s.n, verdict: "nothing to check" }
                : { n: s.n, verdict: "supported", cites: [await citeFor(agent, s.text, cites)] },
            );
          }
          const page2 = structured<ReportResult>(
            await agent.callTool({
              name: "report_check",
              arguments: { mindId, task: preloaded.task, results: page1Results },
            }),
          );
          page2Bytes = Buffer.byteLength(JSON.stringify(page2), "utf8");
          page2Passages = page2.passages?.length ?? 0;
          page2Refs = (page2.references ?? []).map((r) => r.text);

          let task = page2.task ?? "";
          let sentences = page2.sentences ?? [];
          let refs = page2.references;
          while (sentences.length > 0) {
            const results = [];
            for (const s of sentences) {
              results.push(
                s.text === "References"
                  ? { n: s.n, verdict: "nothing to check" }
                  : { n: s.n, verdict: "supported", cites: [await citeFor(agent, s.text, cites)] },
              );
            }
            const next = structured<ReportResult>(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task,
                  results,
                  ...(refs && { references: reader(refs) }),
                },
              }),
            );
            task = next.task ?? "";
            sentences = next.sentences ?? [];
            refs = next.references;
          }
          return { kind: "finished", reply: "Checked handed-over file with references." };
        });

        const prose = Array.from({ length: 4 }, (_, i) => sentenceEn(i + 1));
        const ctx = await setupConversationNote(run.adapter, {
          sentences: prose,
          client: "antigravity",
        });
        try {
          const blocks = [
            ...prose.map((text) => note(text)),
            heading(1, "References"),
            note(ALDRIDGE),
            note(BHATIA),
            note(COLE),
          ];
          writeMind(ctx.mindClient, blocks);
          ctx.mindClient.doc.transact(() => {
            writeVerification(ctx.mindClient.doc.getMap(MIND_SETTINGS_FIELD), {
              documentId: "harbour-ref-file",
              documentName: "Harbour-Ref-File.docx",
              pages: Object.fromEntries(blocks.map((b) => [String(b.attrs?.id), 1])),
              claims: null,
              comments: false,
            });
          });
          await ctx.mindClient.settled();

          await ctx.core.askInNote({
            mindId: ctx.mindId,
            pairingId: ctx.pairingId,
            words: "Check this Note.",
            purpose: { kind: "check" },
          });
          const end = await ctx.ended(1, 60_000);
          expect(run.failure()).toBeNull();
          expect(end?.state).toBe("landed");
          expect(page2Passages).toBeGreaterThan(0);
          expect(page2Refs).toEqual([ALDRIDGE, BHATIA, COLE]);
          expect(page2Bytes).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
          expect(
            referencesLeftOutOf(
              readMind(ctx.mindClient),
              mindCheckOf(ctx.mindClient.doc)?.skipped ?? [],
            ),
          ).toBe(3);
          const final = await ctx.counts();
          expect(final.supported).toBe(4);
          expect(final.notChecked).toBe(0);
        } finally {
          ctx.cleanup();
        }
      }
    }, 120_000);

    // Follow-up #7700983473 item 5: workbook rows wider than 30 cells stay whole on a conversation Check's first page (case table: 31, 90, >90, two long rows, merged cell).
    // protects=workbook rows wider than 30 cells stay whole on a conversation Check's first page (ending before the row or holding all of it, never splitting at 3) across rows of 31, 90, >90, two long rows in a line, and merged cells (#4036); fails_when=a 31- or 90-cell row splits at 3, two long rows split across pages, or a merged-cell row splits or loses a cell
    it("keeps workbook rows wider than 30 cells whole on conversation Check first page across the full case table", async () => {
      const makeCells = (row: number, count: number) =>
        Array.from({ length: count }, (_, idx) => ({
          cell: `Schedule!${columnLetters(idx + 1)}${row}`,
        }));

      // Boundary unit checks on conversationCheckPageCap (with and without leading sheet heading).
      expect(conversationCheckPageCap([...makeCells(2, 31), ...makeCells(3, 4)], true, {})).toEqual(
        {
          pageCap: 31,
          isWorkbookPage: true,
        },
      );
      expect(
        conversationCheckPageCap([{}, ...makeCells(2, 31), ...makeCells(3, 4)], true, {}),
      ).toEqual({
        pageCap: 32,
        isWorkbookPage: true,
      });
      expect(conversationCheckPageCap([...makeCells(2, 2), ...makeCells(3, 31)], true, {})).toEqual(
        {
          pageCap: 2,
          isWorkbookPage: true,
        },
      );
      expect(conversationCheckPageCap([...makeCells(2, 90), ...makeCells(3, 4)], true, {})).toEqual(
        {
          pageCap: 90,
          isWorkbookPage: true,
        },
      );
      // With a leading sheet heading, heading + 90 cells = 91 > 90, so page 1 ends before Row 2 (cap 1) and page 2 holds all 90 cells whole.
      expect(
        conversationCheckPageCap([{}, ...makeCells(2, 90), ...makeCells(3, 4)], true, {}),
      ).toEqual({
        pageCap: 1,
        isWorkbookPage: true,
      });
      // Row wider than a whole page (95 > 90): starting at index 0 takes 90; after a heading ends before Row 2 (cap 1) so page 2 takes a full 90.
      expect(conversationCheckPageCap([...makeCells(2, 95), ...makeCells(3, 4)], true, {})).toEqual(
        {
          pageCap: 90,
          isWorkbookPage: true,
        },
      );
      expect(
        conversationCheckPageCap([{}, ...makeCells(2, 95), ...makeCells(3, 4)], true, {}),
      ).toEqual({
        pageCap: 1,
        isWorkbookPage: true,
      });
      // Two long rows in a line (35 + 35, and 50 + 50): page 1 holds Row 2 whole without touching Row 3.
      expect(
        conversationCheckPageCap([...makeCells(2, 35), ...makeCells(3, 35)], true, {}),
      ).toEqual({
        pageCap: 35,
        isWorkbookPage: true,
      });
      expect(
        conversationCheckPageCap([{}, ...makeCells(2, 50), ...makeCells(3, 50)], true, {}),
      ).toEqual({
        pageCap: 51,
        isWorkbookPage: true,
      });

      // End-to-end workbook helper through hand_over_file + core.askInNote.
      const runWorkbookCase = async (wbBytes: Uint8Array, filename: string) => {
        const sources = await createSourceFolder();
        const [ledgerPath, wbPath] = await Promise.all([
          writeSourceFile(sources, "Ledger.md", "# Ledger\n\nPlaceholder ledger.\n"),
          writeSourceFile(sources, filename, wbBytes),
        ]);
        const pages: { cells: string[]; totalItems: number }[] = [];
        const seenCells: string[] = [];
        let wbMindId = "";

        const run = makeRunner(async (agent, request) => {
          const convDir = filesFolderOf(request);
          const handPath = convDir
            ? await writeSourceFile(await realpath(convDir), filename, wbBytes)
            : wbPath;
          const handed = await called(agent, "hand_over_file", { path: handPath });
          expect(handed.refused).toBe(false);
          wbMindId = (handed.given as { mindId: string }).mindId;
          const { page: first } = await drawPastRuleParts(async (task) =>
            structured<DrawnTaskResult>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: wbMindId, ...(task && { task }) },
              }),
            ),
          );
          let task = first.task;
          let sentences = first.sentences;
          while (sentences.length > 0) {
            const cells = sentences.flatMap((s) => (s.cell ? [s.cell] : []));
            pages.push({ cells, totalItems: sentences.length });
            seenCells.push(...cells);
            const rep = structured<ReportResult>(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: wbMindId,
                  task,
                  results: sentences.map((s) =>
                    s.cell
                      ? { n: s.n, verdict: "not found" }
                      : { n: s.n, verdict: "nothing to check" },
                  ),
                },
              }),
            );
            task = rep.task ?? "";
            sentences = rep.sentences ?? [];
          }
          return { kind: "finished", reply: "Workbook checked." };
        });

        const wbAdapters = convFiles
          ? await (async () => {
              const base = await ownAiWithFiles(run.adapter, true);
              const baseFolder = base.ownAi.folder;
              return {
                ...base,
                ownAi: {
                  ...base.ownAi,
                  ...(baseFolder && {
                    folder: async (key: string) => {
                      const dir = await baseFolder(key);
                      return dir ? realpath(dir) : null;
                    },
                  }),
                },
              };
            })()
          : { ownAi: { ...run.adapter, folder: async () => sources } };
        const { core } = await startAgentsCore(
          checkingModel({}, []),
          { ...wbAdapters, canvasFiles: createCanvasFiles(join(sources, "canvases")) },
          { modelSetUp: false },
        );
        try {
          const [ledgerDoc] = await addAndProcess(core, [ledgerPath]);
          if (!ledgerDoc) throw new Error("Missing ledger doc");
          const folder = await core.createLibraryGroup({ name: "WideWB", description: "" });
          await core.assignDocumentGroup(ledgerDoc.id, folder.id);
          await core.setAgentsEnabled(true);
          const connected = await core.connectAgent({
            name: "Claude Code",
            client: "claude-code",
            folderIds: [folder.id],
            propose: true,
          });
          const noteMind = await core.createMind({
            title: "Wide workbook chat",
            folderId: folder.id,
          });
          const ends: string[] = [];
          core.on("agents.noteTurn", (ev) => {
            if (ev.state !== "working") ends.push(ev.state);
          });
          await core.askInNote({
            mindId: noteMind.id,
            pairingId: connected.pairing.id,
            words: "Check this Note.",
            purpose: { kind: "check" },
          });
          await expect.poll(() => ends.length, { timeout: 60_000 }).toBe(1);
          expect(run.failure()).toBeNull();
          expect(ends[0]).toBe("landed");
          const wbView = await noteCheckView(core, wbMindId);
          wbView.client.doc.destroy();
          expect(wbView.health.unexamined.length + wbView.health.unchecked.length).toBe(0);
          // No cell checked twice.
          expect(new Set(seenCells).size).toBe(seenCells.length);
          return { pages, seenCells };
        } finally {
          core.close();
        }
      };

      const buildWideWorkbook = (rowWidths: readonly number[]): Uint8Array => {
        const wb = new WorkbookBuilder();
        const maxCols = Math.max(...rowWidths);
        const sheet = wb.sheet("Wide").text("A1", "Row");
        for (let c = 1; c <= maxCols; c += 1) {
          sheet.text(`${columnLetters(c)}1`, `C${c}`);
        }
        rowWidths.forEach((width, idx) => {
          const r = idx + 2;
          sheet.text(`A${r}`, `Row ${idx + 1}`);
          for (let c = 1; c <= width; c += 1) {
            sheet.number(`${columnLetters(c)}${r}`, 100 + idx * 100 + c);
          }
        });
        return wb.xlsx();
      };

      const assertNoSplitRows = (pages: readonly { cells: string[] }[]) => {
        const seenRows = new Set<string>();
        const summary = pages
          .map((p) => `${p.cells.length}[${p.cells[0] ?? ""}..${p.cells.at(-1) ?? ""}]`)
          .join(", ");
        for (const p of pages) {
          const rows = new Set(
            p.cells.map((c) => workbookRowKeyOf(c)).filter((r): r is string => r !== null),
          );
          for (const row of rows) {
            expect(seenRows.has(row), `row ${row} was split across pages: ${summary}`).toBe(false);
            seenRows.add(row);
          }
        }
      };

      // Case 5a: row of 31 cells (followed by a 4-cell row) stays whole on page 1.
      const case31 = await runWorkbookCase(buildWideWorkbook([31, 4]), "Row31.xlsx");
      expect(case31.pages[0]?.cells).toHaveLength(31);
      expect(case31.pages[1]?.cells).toHaveLength(4);
      assertNoSplitRows(case31.pages);

      // Case 5b: row of 90 cells (followed by a 4-cell row) stays whole on one page (never split at 3 or 89).
      const case90 = await runWorkbookCase(buildWideWorkbook([90, 4]), "Row90.xlsx");
      expect(case90.seenCells).toHaveLength(94);
      assertNoSplitRows(case90.pages);
      expect(case90.pages.some((p) => p.cells.length === 90)).toBe(true);

      // Case 5c: row of more than a whole page (95 cells) never splits at 3; takes a full 90-cell page then remaining 5.
      const case95 = await runWorkbookCase(buildWideWorkbook([95, 4]), "Row95.xlsx");
      expect(case95.seenCells).toHaveLength(99);
      const nonEmpty95 = case95.pages.filter((p) => p.cells.length > 0);
      expect(nonEmpty95[0]?.cells.length).toBeGreaterThan(3);
      expect(nonEmpty95[0]?.cells.length).toBeLessThanOrEqual(CONVERSATION_WORKBOOK_PAGE_SENTENCES);
      expect(nonEmpty95.reduce((sum, p) => sum + p.cells.length, 0)).toBe(99);

      // Case 5d: two long rows in a line (50 + 50 + 50) stay whole across pages, zero split rows.
      const caseTwoLong = await runWorkbookCase(buildWideWorkbook([50, 50, 50]), "TwoLong.xlsx");
      expect(caseTwoLong.seenCells).toHaveLength(150);
      assertNoSplitRows(caseTwoLong.pages);
      expect(
        caseTwoLong.pages.filter((p) => p.cells.length > 0).map((p) => p.cells.length),
      ).toEqual([50, 50, 50]);

      // Case 5e: a merged cell (horizontal merge B2:D2 inside a 31-cell wide row + vertical merge B3:B4 across rows 3 and 4).
      const inline = (ref: string, text: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
      const headerCells = [inline("A1", "Item")];
      for (let c = 1; c <= 33; c += 1) headerCells.push(inline(`${columnLetters(c)}1`, `C${c}`));
      // Row 2: B2:D2 merged (1 cell covering 3 columns) + E2..AH2 (30 more cells) = 31 checkable cells in Row 2.
      const row2Cells = [inline("A2", "WideMerged"), `<c r="B2"><v>100</v></c>`];
      for (let c = 4; c <= 33; c += 1) {
        row2Cells.push(`<c r="${columnLetters(c)}2"><v>${100 + c}</v></c>`);
      }
      const row3Cells = [
        inline("A3", "VertTop"),
        `<c r="B3"><v>201</v></c>`,
        `<c r="C3"><v>202</v></c>`,
        `<c r="D3"><v>203</v></c>`,
      ];
      const row4Cells = [
        inline("A4", "VertBottom"),
        `<c r="C4"><v>302</v></c>`,
        `<c r="D4"><v>303</v></c>`,
      ];
      const mergedBytes = xlsxPackage({
        sheets: [
          {
            name: "MergedWide",
            xml: [
              "<sheetData>",
              `<row r="1">${headerCells.join("")}</row>`,
              `<row r="2">${row2Cells.join("")}</row>`,
              `<row r="3">${row3Cells.join("")}</row>`,
              `<row r="4">${row4Cells.join("")}</row>`,
              "</sheetData>",
              '<mergeCells count="2"><mergeCell ref="B2:D2"/><mergeCell ref="B3:B4"/></mergeCells>',
            ].join(""),
          },
        ],
      });
      const caseMerged = await runWorkbookCase(mergedBytes, "MergedWide.xlsx");
      expect(caseMerged.pages[0]?.cells).toHaveLength(31);
      expect(caseMerged.pages[0]?.cells).toContain("MergedWide!B2");
      expect(caseMerged.seenCells).toContain("MergedWide!B3");
      expect(caseMerged.seenCells).toHaveLength(36);
      assertNoSplitRows(caseMerged.pages);
    }, 180_000);

    // Follow-up #7700983473 item 6: a Check button pressed while a conversation Check is under way takes its own first page of 3; neither marks a sentence twice or loses one.
    // protects=concurrent Check button pressed during a conversation Check takes its own first page of 3 while both runs share the Note cleanly with zero duplicate or lost sentences (#4036); fails_when=button skips its first page of 3, either run marks a sentence twice, or any sentence ends unmarked
    it("lets a Check button pressed during a conversation Check take its own first page of 3 with every sentence marked once", async () => {
      const convPage1Drawn = gate();
      const buttonPage1Drawn = gate();
      const releaseBoth = gate();

      let convFirstPage = 0;
      const buttonFirstPages: number[] = [];
      const convReported: string[] = [];
      const buttonReported: string[] = [];
      let activeRuns = 0;

      const run = makeRunner(async (agent, request) => {
        activeRuns += 1;
        try {
          const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
          const cites = new Map<string, CiteValue>();
          const isButton = request.prompt.includes("The User pressed Check");
          const first = structured<DrawnTaskResult>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          if (isButton) {
            buttonFirstPages.push(first.sentences.length);
            buttonPage1Drawn.reached();
            await releaseBoth.shut;
          } else {
            convFirstPage = first.sentences.length;
            convPage1Drawn.reached();
            await releaseBoth.shut;
          }

          let task = first.task;
          let sentences = first.sentences;
          while (sentences.length > 0) {
            const next = await reportSupported(agent, mindId, task, sentences, cites);
            expect(next.marked).toBe(sentences.length);
            for (const s of sentences) {
              if (isButton) buttonReported.push(s.text);
              else convReported.push(s.text);
            }
            task = next.task ?? "";
            sentences = next.sentences ?? [];
          }
          return { kind: "finished", reply: isButton ? "" : "Conversation check finished." };
        } finally {
          activeRuns -= 1;
        }
      });

      const sentences = Array.from({ length: 20 }, (_, i) => sentenceEn(i + 1));
      const ctx = await setupConversationNote(run.adapter, { sentences });
      try {
        await ctx.core.askInNote({
          mindId: ctx.mindId,
          words: "Check this Note.",
          purpose: { kind: "check" },
        });
        await convPage1Drawn.at;

        const btn = await ctx.core.checkWithOwnAi(ctx.mindId);
        expect(btn.kind).toBe("started");
        await buttonPage1Drawn.at;

        releaseBoth.open();
        const convEnd = await ctx.ended(1, 60_000);
        await expect
          .poll(
            async () => {
              const running = await ctx.core.listRunningChecks();
              return activeRuns === 0 && running.ownAi.length === 0 && running.builtIn.length === 0;
            },
            { timeout: 60_000 },
          )
          .toBe(true);
        await expect
          .poll(() => ctx.checkEnds.length, { timeout: 30_000 })
          .toBeGreaterThanOrEqual(1);
        expect(run.failure()).toBeNull();
        expect(convEnd?.state).toBe("landed");
        expect(ctx.checkEnds.every((ev) => ev.outcome === "landed")).toBe(true);

        expect(convFirstPage).toBe(DEFAULT_CHECK_FIRST_DRAW);
        expect(buttonFirstPages.length).toBeGreaterThan(0);
        expect(buttonFirstPages[0]).toBe(DEFAULT_CHECK_FIRST_DRAW);

        // Strictly disjoint sets: no sentence reported twice, none lost.
        const convSet = new Set(convReported);
        const buttonSet = new Set(buttonReported);
        expect(convSet.size).toBe(convReported.length);
        expect(buttonSet.size).toBe(buttonReported.length);
        for (const s of buttonSet) {
          expect(convSet.has(s), `sentence marked by both runs: ${s}`).toBe(false);
        }
        expect(convReported.length + buttonReported.length).toBe(20);
        expect(new Set([...convReported, ...buttonReported])).toEqual(new Set(sentences));

        const final = await ctx.counts();
        expect(final.supported).toBe(20);
        expect(final.notChecked).toBe(0);
      } finally {
        ctx.cleanup();
      }
    }, 90_000);
  });
});
