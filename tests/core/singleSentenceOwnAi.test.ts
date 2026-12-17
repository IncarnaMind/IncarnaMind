/**
 * One-sentence checks routed to the User's own AI when no built-in model is set up (#4265):
 * Check now, Search all Documents, Check anyway on an opinion, and re-check after wording edits
 * narrow the same own-AI check pipeline to the chosen sentence(s) without starting a whole-Note
 * check, while profiles with a built-in model keep using it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { CHECK_ANYWAY_REFUSAL_LINE } from "../../src/core/answers/checks/narrowCheck";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { reasonText } from "../../src/shared/claimReason";
import { translate } from "../../src/shared/i18n";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { setMindScope } from "../../src/shared/mindScope";
import { readOpinionSentences, writeOpinionSentences } from "../../src/shared/opinions";
import { folderScope } from "../../src/shared/searchScope";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon.",
  "",
  "The range of a spring tide is the largest of the month.",
].join("\n");

const GLACIERS = ["# Glaciers", "", "Alpine glaciers retreat fastest in warm summers."].join("\n");

const SPRING = "Spring tides happen twice every month.";
const ALPINE = "Alpine glaciers retreat fastest during warm summers.";
const OPINION = "Coastal walks feel calmer at dusk.";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

function makeRunner(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  status: OwnAiStatus = { kind: "ready" },
  installed = true,
) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => installed,
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code" || client === "antigravity",
    status: async () => status,
    async run(request) {
      runs.push(request);
      request.started?.();
      return act(await connectLegacyAgent(request.server), request);
    },
  };
  return { adapter, runs };
}

const untilStopped = (_agent: Agent, request: RunRequest) =>
  new Promise<RunEnd>((resolve) => {
    if (request.signal.aborted) resolve({ kind: "finished", reply: "" });
    request.signal.addEventListener("abort", () => resolve({ kind: "finished", reply: "" }), {
      once: true,
    });
  });

async function setup({
  ownAi,
  modelSetUp = false,
  connectClaude = true,
  claudeFolders = "both",
  sentences = [SPRING],
  files,
}: {
  ownAi?: OwnAiRunner;
  modelSetUp?: boolean;
  connectClaude?: boolean;
  claudeFolders?: "both" | "coast";
  sentences?: readonly string[];
  files?: boolean;
}) {
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const modelCalls: unknown[] = [];
  const model = checkingModel(
    {
      [SPRING]: {
        verdict: "supported",
        quote: "Spring tides happen twice a month",
        says: "Backed by the built-in model.",
      },
    },
    modelCalls as Parameters<typeof checkingModel>[1],
  );
  const started = await startAgentsCore(
    model,
    {
      canvasFiles,
      ...(ownAi && (files === undefined ? { ownAi } : await ownAiWithFiles(ownAi, files))),
      ...(files !== undefined && { conversationFiles: files }),
    },
    { modelSetUp },
  );
  const { core } = started;
  const sources = await createSourceFolder();
  const [tides, glaciers] = await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", TIDES),
    await writeSourceFile(sources, "Glaciers.md", GLACIERS),
  ]);
  if (!tides || !glaciers) throw new Error("Documents were not added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "Sea notes." });
  const ice = await core.createLibraryGroup({ name: "Ice", description: "Mountain notes." });
  await core.assignDocumentGroup(tides.id, coast.id);
  await core.assignDocumentGroup(glaciers.id, ice.id);
  await core.setAgentsEnabled(true);
  if (connectClaude) {
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: claudeFolders === "coast" ? [coast.id] : [coast.id, ice.id],
      propose: false,
    });
  }
  const mind = await core.createMind({ title: "Field notes", folderId: coast.id });
  const client = await connectToMind(core, mind.id);
  const blocks = sentences.map((text) => note(text));
  writeMind(client, blocks);
  const ids = blocks.map((block) => String(block.attrs?.id ?? ""));
  await client.settled();
  const ownEnds: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ownEnds.push(end));
  const spans = async () => {
    await client.settled();
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    return claimSpans(readMind(client), null).map((span) => ({
      id: span.check.id,
      text: span.sentence.text,
      widened: span.check.scope.widened,
      says: span.check.says,
      reason: span.check.reason,
      detail: span.check.detail,
      unsupportedWord: span.check.unsupported?.word ?? null,
      unsupportedReason: span.check.unsupported?.reason ?? null,
      citedCaseUnchecked: span.check.citedCaseUnchecked,
      citedCaseFound: span.check.citedCaseFound,
      state: claimCheckShown(span.check, {
        footing: "not-yet-known",
        text: span.sentence.text,
        versions,
        folderId: coast.id,
        scope: null,
      }).state,
    }));
  };
  return { ...started, core, mindId: mind.id, coast, client, ids, ownEnds, spans, modelCalls };
}

async function citeIn(agent: Agent, query: string, quote: string): Promise<string> {
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query } }),
  );
  if (passages.length === 0) return "";
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote })) },
    }),
  );
  return citations.find((each) => each.cite !== null)?.cite ?? "";
}

describe("one-sentence checks on the User's own AI (#4265)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a single-sentence check on a 30-sentence Note sends only that one sentence to the User's own AI, lands its code-confirmed mark, leaves the other 29 untouched, and starts no whole-Note check; fails_when=the runner receives all 30 sentences, touches mindCheck, or emits a whole-Note ownCheck event
  it("narrows a 30-sentence Note to the one requested sentence without touching mindCheck", async () => {
    const sentences = Array.from({ length: 30 }, (_, i) =>
      i === 17 ? SPRING : `Measurement number ${i + 1} was recorded at the station.`,
    );
    const seen: { text: string }[][] = [];
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      seen.push(given.sentences.map(({ n, text }) => ({ n, text })));
      const cite = await citeIn(agent, "spring tides", "Spring tides happen twice a month");
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "supported", cites: [cite] }],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, client, ids, ownEnds, spans } = await setup({
      ownAi: run.adapter,
      sentences,
    });
    const askedConsent: string[] = [];
    core.on("consent.requested", (request) => askedConsent.push(request.flow.id));
    const targetBlockId = ids[17];
    if (!targetBlockId) throw new Error("Missing target block id.");

    const result = await core.checkSentences({
      requestId: "req-narrow-30",
      mindId,
      from: { blockId: targetBlockId, offset: 0 },
      to: { blockId: targetBlockId, offset: SPRING.length },
      action: "check-against-documents",
    });

    expect(result).toMatchObject({ kind: "checked", checked: 1 });
    expect(askedConsent).toEqual([]);
    expect(run.runs).toHaveLength(1);
    expect(seen).toEqual([[{ n: 1, text: SPRING }]]);
    expect(await spans()).toEqual([
      expect.objectContaining({ text: SPRING, state: "supported", widened: false }),
    ]);
    expect(mindCheckOf(client.doc)).toBeNull();
    expect(ownEnds).toEqual([]);
  });

  // protects=Search all Documents widens a single-sentence own-AI check beyond the Note's Folder and records scope.widened; fails_when=the narrowed check stays restricted to the Note's Folder or loses the widened flag
  it("widens scope to every Document when allDocuments is true", async () => {
    const unconfirmedByCall: number[][] = [];
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const cite = await citeIn(agent, "Alpine glaciers", "Alpine glaciers retreat fastest");
      const first = structured<{ marked: number; unconfirmed: number[]; task?: string }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "supported", cites: [cite] }],
          },
        }),
      );
      unconfirmedByCall.push(first.unconfirmed);
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, ids, spans } = await setup({ ownAi: run.adapter, sentences: [ALPINE] });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    const inFolder = await core.checkSentences({
      requestId: "req-folder",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: ALPINE.length },
      action: "check-against-documents",
      allDocuments: false,
    });
    expect(unconfirmedByCall).toEqual([[]]);
    expect(inFolder).toMatchObject({ kind: "checked", checked: 0 });
    expect(await spans()).toEqual([
      expect.objectContaining({
        text: ALPINE,
        state: "not-checked",
        reason: "outside-scope",
        detail: "Glaciers",
        widened: false,
      }),
    ]);

    const widened = await core.checkSentences({
      requestId: "req-widened",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: ALPINE.length },
      action: "check-against-documents",
      allDocuments: true,
    });
    expect(unconfirmedByCall).toEqual([[], []]);
    expect(widened).toMatchObject({ kind: "checked", checked: 1 });
    expect(await spans()).toEqual([
      expect.objectContaining({ text: ALPINE, state: "supported", widened: true }),
    ]);
  });

  // protects=Search all Documents on a Note whose chosen scope holds no Document starts the User's own AI, as it searches every Document; fails_when=the check stops before its run, saying there is no Document to search
  it("starts a Search all Documents check when the Note's chosen scope holds none", async () => {
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const cite = await citeIn(agent, "Alpine glaciers", "Alpine glaciers retreat fastest");
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "supported", cites: [cite] }],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, client, ids, spans } = await setup({
      ownAi: run.adapter,
      sentences: [ALPINE],
    });
    const empty = await core.createLibraryGroup({ name: "Empty", description: "Nothing yet." });
    setMindScope(client.doc, folderScope(empty.id));
    await client.settled();
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");
    const check = (allDocuments: boolean) =>
      core.checkSentences({
        requestId: `req-all-${allDocuments}`,
        mindId,
        from: { blockId, offset: 0 },
        to: { blockId, offset: ALPINE.length },
        action: "check-against-documents",
        allDocuments,
      });

    expect(await check(false)).toMatchObject({ kind: "no-documents" });
    expect(run.runs).toHaveLength(0);
    expect(await check(true)).toMatchObject({ kind: "checked", checked: 1 });
    expect(run.runs).toHaveLength(1);
    expect(await spans()).toEqual([
      expect.objectContaining({ text: ALPINE, state: "supported", widened: true }),
    ]);
  });

  // protects=#4244: a sentence too long for one result, checked alone with Search all Documents in a Note whose chosen scope holds no Document, is Not checked as too long within all Documents; fails_when=marking it reads the chosen scope, the AI's call errors and the sentence shows Check failed
  it("marks a too-long sentence checked with Search all Documents as too long", async () => {
    const long = `Alpine glaciers retreat fastest, ${"measured by hand at dawn and dusk along the ridge, ".repeat(1_300)}in warm summers.`;
    const errors: string[] = [];
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = (await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId },
      })) as { isError?: boolean; content?: { text?: string }[] };
      if (given.isError) errors.push(given.content?.[0]?.text ?? "");
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, client, ids, spans } = await setup({
      ownAi: run.adapter,
      sentences: [long],
    });
    const empty = await core.createLibraryGroup({ name: "Empty", description: "Nothing yet." });
    setMindScope(client.doc, folderScope(empty.id));
    await client.settled();
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    await core.checkSentences({
      requestId: "req-all-long",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: long.length },
      action: "check-against-documents",
      allDocuments: true,
    });
    expect(errors).toEqual([]);
    expect(await spans()).toEqual([
      expect.objectContaining({ state: "not-checked", reason: "too-long", widened: true }),
    ]);
  });

  // protects=Check anyway on an opinion preserves the part id, clears the sentence from opinionSentences, and refuses a nothing-to-check dismissal; fails_when=the AI can skip the opinion with nothing-to-check, the opinion entry stays, or the part id changes
  it("checks an opinion part anyway, removes it from opinionSentences, and refuses nothing-to-check", async () => {
    let dismissalRejected = false;
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const dismissed = structured<{ marked: number; unconfirmed: number[]; task?: string }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "nothing to check" }],
          },
        }),
      );
      dismissalRejected =
        dismissed.marked === 0 && dismissed.unconfirmed.includes(given.sentences[0]?.n ?? -1);
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: dismissed.task ?? given.task,
            results: [
              {
                n: given.sentences[0]?.n,
                verdict: "not found",
                explanation: "The Documents do not mention coastal walks at dusk.",
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, client, ids, spans } = await setup({
      ownAi: run.adapter,
      sentences: [OPINION],
    });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");
    writeOpinionSentences(client.doc, [
      {
        id: "opinion-part-1",
        blockId,
        text: OPINION,
        occurrence: 0,
        parts: [
          {
            span: { start: 0, end: OPINION.length },
            kind: "opinion",
            verdict: null,
            evidence: [],
            says: null,
            unsupported: null,
            calculation: null,
            reason: null,
            detail: null,
            versions: [],
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
          },
        ],
      },
    ]);
    await client.settled();

    const result = await core.checkSentences({
      requestId: "req-opinion",
      mindId,
      part: { id: "opinion-part-1", span: { start: 0, end: OPINION.length } },
      from: { blockId, offset: 0 },
      to: { blockId, offset: OPINION.length },
      action: "check-against-documents",
    });

    expect(result).toMatchObject({ kind: "checked", checked: 1 });
    expect(dismissalRejected).toBe(true);
    expect(await spans()).toEqual([
      expect.objectContaining({
        id: "opinion-part-1",
        text: OPINION,
        state: "unsupported",
        unsupportedWord: "not-found",
      }),
    ]);
    expect(readOpinionSentences(client.doc)).toEqual([]);
  });

  // protects=a single-sentence check never starts a second own-AI run while a whole-Note own-AI check is running on the same Note; fails_when=two own-AI runs overlap on the same Note
  it("refuses to start alongside an active whole-Note own-AI check on the same Note", async () => {
    const run = makeRunner(untilStopped);
    const { core, mindId, ids, spans } = await setup({ ownAi: run.adapter, sentences: [SPRING] });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    const started = await core.checkWithOwnAi(mindId);
    expect(started.kind).toBe("started");
    await expect.poll(() => run.runs.length).toBe(1);

    const concurrent = await core.checkSentences({
      requestId: "req-concurrent",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });
    expect(concurrent).toEqual({ kind: "cancelled" });
    expect(run.runs).toHaveLength(1);
    expect(await spans()).toEqual([]);

    await core.stopOwnAiCheck(mindId);
  });

  // protects=without a built-in model or connected own AI, a single-sentence check returns not-ready (no-provider) and writes no mark; fails_when=a mark is left stuck checking or a run starts
  it("returns not-ready without changing marks when no AI is connected", async () => {
    const run = makeRunner(untilStopped, { kind: "missing" }, false);
    const { core, mindId, ids, spans } = await setup({
      ownAi: run.adapter,
      connectClaude: false,
      sentences: [SPRING],
    });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    const result = await core.checkSentences({
      requestId: "req-no-ai",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });

    expect(result).toEqual({
      kind: "not-ready",
      readiness: { ready: false, reason: "no-provider" },
    });
    expect(run.runs).toHaveLength(0);
    expect(await spans()).toEqual([]);
  });

  // protects=profiles with a built-in model set up keep using the built-in model for single-sentence checks rather than switching to the User's own AI; fails_when=the own-AI runner is invoked when a built-in model is ready
  it("keeps using the built-in model when one is set up", async () => {
    const run = makeRunner(untilStopped);
    const { core, mindId, ids, spans, modelCalls } = await setup({
      ownAi: run.adapter,
      modelSetUp: true,
      sentences: [SPRING],
    });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    const result = await core.checkSentences({
      requestId: "req-built-in",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });

    expect(result).toMatchObject({ kind: "checked", checked: 1 });
    expect(run.runs).toHaveLength(0);
    expect(modelCalls.length).toBeGreaterThan(0);
    expect(await spans()).toEqual([
      expect.objectContaining({
        text: SPRING,
        state: "supported",
      }),
    ]);
  });

  // protects=a single-sentence own-AI check uses the same code confirmation as whole-Note Check and never marks a sentence supported without a verified Passage quote; fails_when=a supported verdict with no citation lands as supported
  it("never marks a single sentence supported without a confirmed Citation", async () => {
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "supported", cites: [] }],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, ids, spans } = await setup({ ownAi: run.adapter, sentences: [SPRING] });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    await core.checkSentences({
      requestId: "req-unverified",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });

    const landed = await spans();
    expect(landed).toHaveLength(1);
    expect(landed[0]?.state).not.toBe("supported");
  });

  // protects=Check anyway refuses own view on the first report with one plain line naming open verdicts, lets a second verdict land, and turns two consecutive refusals into not found rather than leaving the sentence out; fails_when=own view lands on Check anyway or two refusals leave the sentence unmarked or as own view
  it("refuses own view on Check anyway and lands not found after two refusals", async () => {
    let firstRefusalNext = "";
    let firstRefusalMarked = -1;
    const runFirstRefuseThenLand = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const first = structured<{ marked: number; unconfirmed: number[]; next: string | null }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "own view", explanation: "Opinion." }],
          },
        }),
      );
      firstRefusalMarked = first.marked;
      firstRefusalNext = first.next ?? "";
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [
              {
                n: given.sentences[0]?.n,
                verdict: "not found",
                explanation: "Not mentioned in the Documents.",
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });

    const firstCase = await setup({
      ownAi: runFirstRefuseThenLand.adapter,
      sentences: [OPINION],
    });
    const blockA = firstCase.ids[0];
    if (!blockA) throw new Error("Missing block id.");
    writeOpinionSentences(firstCase.client.doc, [
      {
        id: "opinion-refuse-1",
        blockId: blockA,
        text: OPINION,
        occurrence: 0,
        parts: [
          {
            span: { start: 0, end: OPINION.length },
            kind: "opinion",
            verdict: null,
            evidence: [],
            says: null,
            unsupported: null,
            calculation: null,
            reason: null,
            detail: null,
            versions: [],
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
          },
        ],
      },
    ]);
    const res1 = await firstCase.core.checkSentences({
      requestId: "req-own-view-1",
      mindId: firstCase.mindId,
      part: { id: "opinion-refuse-1", span: { start: 0, end: OPINION.length } },
      from: { blockId: blockA, offset: 0 },
      to: { blockId: blockA, offset: OPINION.length },
      action: "check-against-documents",
    });
    expect(res1).toMatchObject({ kind: "checked", checked: 1 });
    expect(firstRefusalMarked).toBe(0);
    expect(firstRefusalNext).toContain(CHECK_ANYWAY_REFUSAL_LINE);
    expect(await firstCase.spans()).toEqual([
      expect.objectContaining({
        id: "opinion-refuse-1",
        state: "unsupported",
        unsupportedWord: "not-found",
      }),
    ]);

    let secondCallMarked = -1;
    const runDoubleRefusal = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const first = structured<{ marked: number; unconfirmed: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "own view", explanation: "Opinion." }],
          },
        }),
      );
      expect(first.marked).toBe(0);
      expect(first.unconfirmed).toContain(given.sentences[0]?.n);
      const second = structured<{ marked: number; unconfirmed: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [
              { n: given.sentences[0]?.n, verdict: "own view", explanation: "Still opinion." },
            ],
          },
        }),
      );
      secondCallMarked = second.marked;
      return { kind: "finished", reply: "" };
    });

    const secondCase = await setup({ ownAi: runDoubleRefusal.adapter, sentences: [OPINION] });
    const blockB = secondCase.ids[0];
    if (!blockB) throw new Error("Missing block id.");
    writeOpinionSentences(secondCase.client.doc, [
      {
        id: "opinion-refuse-2",
        blockId: blockB,
        text: OPINION,
        occurrence: 0,
        parts: [
          {
            span: { start: 0, end: OPINION.length },
            kind: "opinion",
            verdict: null,
            evidence: [],
            says: null,
            unsupported: null,
            calculation: null,
            reason: null,
            detail: null,
            versions: [],
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
          },
        ],
      },
    ]);
    const res2 = await secondCase.core.checkSentences({
      requestId: "req-own-view-2",
      mindId: secondCase.mindId,
      part: { id: "opinion-refuse-2", span: { start: 0, end: OPINION.length } },
      from: { blockId: blockB, offset: 0 },
      to: { blockId: blockB, offset: OPINION.length },
      action: "check-against-documents",
    });
    expect(res2).toMatchObject({ kind: "checked", checked: 1 });
    expect(secondCallMarked).toBe(1);
    expect(await secondCase.spans()).toEqual([
      expect.objectContaining({
        id: "opinion-refuse-2",
        state: "unsupported",
        unsupportedWord: "not-found",
        unsupportedReason:
          "Checked against the Documents on request; nothing supporting this was found.",
      }),
    ]);
  });

  // protects=an ACP-only program (Antigravity, no sealedCheck) runs all four single-sentence actions via the narrowed preloaded check offer and lands code-confirmed marks without ever falling back to Connect your AI; fails_when=ACP programs return not-ready or receive more than the one requested sentence
  it.each([false, true])(
    "runs all four single-sentence actions on an ACP-only program (Antigravity) using the narrowed preloaded offer (conversation files %s)",
    async (files) => {
      const preloadedSentenceCounts: number[] = [];
      const run = makeRunner(async (agent, request) => {
        const effectivePrompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const match = effectivePrompt.match(
          /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/,
        );
        expect(match?.[1], "Expected narrowed <preloaded-check-data> in ACP prompt").toBeTruthy();
        const offer = JSON.parse(match?.[1] ?? "{}") as {
          mindId: string;
          task: string;
          sentences: { n: number; text: string }[];
          passages: { text: string }[];
        };
        preloadedSentenceCounts.push(offer.sentences.length);
        const sentence = offer.sentences[0];
        if (!sentence) throw new Error("Empty preloaded offer");
        if (sentence.text === OPINION) {
          const first = structured<{
            marked: number;
            unconfirmed: number[];
            task?: string;
            sentences?: { n: number; text: string }[];
          }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: offer.mindId,
                task: offer.task,
                results: [{ n: sentence.n, verdict: "own view", explanation: "Opinion." }],
              },
            }),
          );
          expect(first.marked).toBe(0);
          expect(first.sentences).toHaveLength(1);
          structured(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: offer.mindId,
                task: first.task ?? offer.task,
                results: [
                  {
                    n: first.sentences?.[0]?.n ?? sentence.n,
                    verdict: "not found",
                    explanation: "Not mentioned in the Documents.",
                  },
                ],
              },
            }),
          );
        } else {
          const quote =
            sentence.text === ALPINE
              ? "Alpine glaciers retreat fastest"
              : "Spring tides happen twice a month";
          const query = sentence.text === ALPINE ? "Alpine glaciers" : "spring tides";
          const passage = offer.passages.find((item) => item.text.includes(quote));
          const cite = files
            ? passage?.text.match(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]]+\]/)?.[0]
            : await citeIn(agent, query, quote);
          if (!cite) throw new Error(`No Citation for ${quote}`);
          structured(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: offer.mindId,
                task: offer.task,
                results: [{ n: sentence.n, verdict: "supported", cites: [cite] }],
              },
            }),
          );
        }
        return { kind: "finished", reply: "Done." };
      });

      const { core, mindId, client, ids, spans } = await setup({
        ownAi: run.adapter,
        connectClaude: false,
        sentences: [SPRING, ALPINE, OPINION, SPRING],
        files,
      });
      await core.setAgentsEnabled(false);
      await core.setOwnAiProgram("antigravity", true);
      await core.chooseNoteMode(mindId, null, "auto");

      const [b0, b1, b2, b3] = ids;
      if (!b0 || !b1 || !b2 || !b3) throw new Error("Missing block ids.");

      // 1. Check on one unchecked sentence
      const r1 = await core.checkSentences({
        requestId: "acp-1",
        mindId,
        from: { blockId: b0, offset: 0 },
        to: { blockId: b0, offset: SPRING.length },
        action: "check-against-documents",
      });
      expect(r1).toMatchObject({ kind: "checked", checked: 1 });

      // 2. Search all Documents (widened to Folder Ice's Glaciers.md)
      const r2 = await core.checkSentences({
        requestId: "acp-2",
        mindId,
        from: { blockId: b1, offset: 0 },
        to: { blockId: b1, offset: ALPINE.length },
        action: "check-against-documents",
        allDocuments: true,
      });
      expect(r2).toMatchObject({ kind: "checked", checked: 1 });

      // 3. Check anyway on an opinion (with first own-view refusal enforced)
      writeOpinionSentences(client.doc, [
        {
          id: "acp-opinion-1",
          blockId: b2,
          text: OPINION,
          occurrence: 0,
          parts: [
            {
              span: { start: 0, end: OPINION.length },
              kind: "opinion",
              verdict: null,
              evidence: [],
              says: null,
              unsupported: null,
              calculation: null,
              reason: null,
              detail: null,
              versions: [],
              excluded: [],
              citedCaseUnchecked: false,
              citedCaseFound: false,
            },
          ],
        },
      ]);
      await client.settled();
      const r3 = await core.checkSentences({
        requestId: "acp-3",
        mindId,
        part: { id: "acp-opinion-1", span: { start: 0, end: OPINION.length } },
        from: { blockId: b2, offset: 0 },
        to: { blockId: b2, offset: OPINION.length },
        action: "check-against-documents",
      });
      expect(r3).toMatchObject({ kind: "checked", checked: 1 });

      // 4. Re-check after wording edit
      const r4 = await core.checkSentences({
        requestId: "acp-4",
        mindId,
        from: { blockId: b3, offset: 0 },
        to: { blockId: b3, offset: SPRING.length },
        action: "check-against-documents",
      });
      expect(r4).toMatchObject({ kind: "checked", checked: 1 });

      expect(preloadedSentenceCounts).toEqual([1, 1, 1, 1]);
      expect(run.runs.map((r) => r.modes?.start)).toEqual(["auto", "auto", "auto", "auto"]);
      expect(run.runs.map((r) => r.client)).toEqual([
        "antigravity",
        "antigravity",
        "antigravity",
        "antigravity",
      ]);
      expect(mindCheckOf(client.doc)).toBeNull();
      const allSpans = await spans();
      expect(allSpans).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: ALPINE, state: "supported", widened: true }),
          expect.objectContaining({
            id: "acp-opinion-1",
            text: OPINION,
            state: "unsupported",
            unsupportedWord: "not-found",
          }),
        ]),
      );
    },
  );

  // protects=refactoring ownRun.ts for narrowed checks leaves the whole-Note check's system prompt, user prompt, and first check_mind_yourself task matching the recorded fixture; fails_when=any character of the whole-Note check's instructions, user prompt, or first task drifts unexpectedly from wholeNoteOwnAiMain.json
  it("keeps whole-Note Check system prompt, user prompt, and first task matching the recorded fixture", async () => {
    const fixture = JSON.parse(
      readFileSync(join(__dirname, "fixtures/wholeNoteOwnAiMain.json"), "utf8"),
    ) as {
      systemPrompt: string;
      userPrompt: string;
      firstCheckTask: Record<string, unknown>;
    };
    const NEAP = "Neap tides have the largest range of the month.";
    const SPRING_MAIN = "Spring tides come twice in every month.";
    let capturedInstructions = "";
    let capturedPrompt = "";
    let capturedTask: Record<string, unknown> = {};
    const run = makeRunner(async (agent, request) => {
      capturedInstructions = request.instructions;
      capturedPrompt = request.prompt;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      capturedTask = structured<Record<string, unknown>>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      return { kind: "finished", reply: "" };
    });

    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const started = await startAgentsCore(
      checkingModel({}, []),
      { canvasFiles, ownAi: run.adapter },
      { modelSetUp: false },
    );
    const { core } = started;
    const sources = await createSourceFolder();
    const [tides] = await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
    if (!tides) throw new Error("Tides was not added.");
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    await core.assignDocumentGroup(tides.id, coast.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [coast.id],
      propose: false,
    });
    const mind = await core.createMind({ title: "Tide notes", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(SPRING_MAIN), note(NEAP)]);
    await client.settled();

    let resolveEnd!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveEnd = resolve;
    });
    core.on("agents.ownCheck", () => resolveEnd());
    await core.checkWithOwnAi(mind.id);
    await done;

    const normalize = (value: string) =>
      value
        .replaceAll(mind.id, "<MIND_ID>")
        .replaceAll(coast.id, "<FOLDER_ID>")
        .replaceAll(tides.id, "<DOC_ID>")
        .replace(/\[:1\.[a-z0-9]+\]/g, "[:1.<HANDLE>]");
    let normTask = normalize(JSON.stringify(capturedTask));
    if (typeof capturedTask.task === "string") {
      normTask = normTask.replaceAll(capturedTask.task, "<TASK_ID>");
    }
    const passages = Array.isArray(capturedTask.passages)
      ? (capturedTask.passages as { passageId?: string }[])
      : [];
    for (const p of passages) {
      if (typeof p.passageId === "string")
        normTask = normTask.replaceAll(p.passageId, "<PASSAGE_ID>");
    }

    expect(normalize(capturedInstructions)).toBe(fixture.systemPrompt);
    expect(normalize(capturedPrompt)).toBe(fixture.userPrompt);
    expect(normTask).toBe(JSON.stringify(fixture.firstCheckTask));
  });

  // protects=a failed sealed run (such as StrayRunError on a tool of its own) is not retried on whole-Note or one-sentence checks, marks the sentence not-checked with reason failed rather than silently reverting, and lets a retry land; fails_when=a failed run silently reverts or retries without matching whole-Note policy
  it("marks not-checked with reason failed when a sealed run fails without retrying, and lets Check again land", async () => {
    let attempts = 0;
    const run = makeRunner(async (agent, request) => {
      attempts += 1;
      if (attempts <= 2) {
        return { kind: "failed", reason: "other" };
      }
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const cite = await citeIn(agent, "spring tides", "Spring tides happen twice a month");
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "supported", cites: [cite] }],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, ids, spans } = await setup({ ownAi: run.adapter, sentences: [SPRING] });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    // 1. Whole-Note check on main does not retry a failed sealed run (1 attempt, ends failed).
    const ended = new Promise<{ outcome: string; problem: string | null }>((resolve) => {
      const off = core.on("agents.ownCheck", (ev) => {
        if (ev.mindId === mindId) {
          off();
          resolve({ outcome: ev.outcome, problem: ev.problem });
        }
      });
    });
    const wholeStart = await core.checkItem({ item: { kind: "note", mindId } });
    expect(wholeStart.kind).toBe("own-ai");
    expect(await ended).toEqual({ outcome: "failed", problem: "failed" });
    expect(attempts).toBe(1);

    // 2. One-sentence check follows the same no-retry policy and marks not-checked/failed (never silent).
    const failed = await core.checkSentences({
      requestId: "req-stray-fail",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });
    expect(failed).toMatchObject({ kind: "checked", sentences: 1, checked: 0 });
    expect(attempts).toBe(2);
    expect(await spans()).toEqual([
      expect.objectContaining({ state: "not-checked", reason: "failed" }),
    ]);

    // 3. Pressing Check again re-checks the sentence and lands supported.
    const retried = await core.checkSentences({
      requestId: "req-stray-retry",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });
    expect(retried).toMatchObject({ kind: "checked", sentences: 1, checked: 1 });
    expect(attempts).toBe(3);
    expect(await spans()).toEqual([expect.objectContaining({ state: "supported" })]);
  });

  // protects=a profile with a built-in model set up still runs single-sentence checks on that built-in model even while an own-AI whole-Note check is running on the same Note (B2); fails_when=checkSentences returns cancelled before preparing the built-in model
  it("runs on the built-in model even while an own-AI whole-Note check is running on the same Note", async () => {
    const run = makeRunner(untilStopped);
    const { core, mindId, ids, spans, modelCalls } = await setup({
      ownAi: run.adapter,
      modelSetUp: true,
      sentences: [SPRING],
    });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    const started = await core.checkWithOwnAi(mindId);
    expect(started.kind).toBe("started");
    await expect.poll(() => run.runs.length).toBe(1);

    const result = await core.checkSentences({
      requestId: "req-builtin-during-own-check",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });
    expect(result).toMatchObject({ kind: "checked", checked: 1 });
    expect(modelCalls.length).toBeGreaterThan(0);
    expect(await spans()).toEqual([expect.objectContaining({ text: SPRING, state: "supported" })]);

    await core.stopOwnAiCheck(mindId);
  });

  // protects=pre-start sealed problems (signed-out, too-old, restricted-mode, unknown) and an uninstalled ACP program return own-ai-problem without writing a checking mark (B3a); fails_when=the call returns checked 0 or Connect your AI
  it("surfaces pre-start sealed problems and missing ACP programs as own-ai-problem without altering marks", async () => {
    const cases: Array<{
      status: OwnAiStatus;
      expected: string;
      versions?: { found: string; lowest: string };
    }> = [
      { status: { kind: "signed-out" }, expected: "signed-out" },
      {
        status: { kind: "too-old", found: "1.0.0", lowest: "2.0.0" },
        expected: "too-old",
        versions: { found: "1.0.0", lowest: "2.0.0" },
      },
      { status: { kind: "restricted-mode" }, expected: "failed" },
      { status: { kind: "unknown" }, expected: "no-answer" },
    ];
    for (const each of cases) {
      const run = makeRunner(untilStopped, each.status, true);
      const { core, mindId, ids, spans } = await setup({
        ownAi: run.adapter,
        sentences: [SPRING],
      });
      const blockId = ids[0];
      if (!blockId) throw new Error("Missing block id.");
      const result = await core.checkSentences({
        requestId: `req-prestart-${each.status.kind}`,
        mindId,
        from: { blockId, offset: 0 },
        to: { blockId, offset: SPRING.length },
        action: "check-against-documents",
      });
      expect(result).toMatchObject({
        kind: "own-ai-problem",
        problem: each.expected,
        ...(each.versions && { versions: each.versions }),
      });
      expect(run.runs).toHaveLength(0);
      expect(await spans()).toEqual([]);
    }

    // ACP program connected but not installed on this computer -> own-ai-problem (missing).
    const missingAcp = makeRunner(untilStopped, { kind: "missing" }, false);
    const acp = await setup({
      ownAi: missingAcp.adapter,
      connectClaude: false,
      sentences: [SPRING],
    });
    await acp.core.setAgentsEnabled(false);
    await acp.core.setOwnAiProgram("antigravity", true);
    const blockId = acp.ids[0];
    if (!blockId) throw new Error("Missing block id.");
    const missingResult = await acp.core.checkSentences({
      requestId: "req-acp-missing",
      mindId: acp.mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });
    expect(missingResult).toMatchObject({
      kind: "own-ai-problem",
      problem: "missing",
      pairing: expect.objectContaining({ client: "antigravity" }),
    });
    expect(await acp.spans()).toEqual([]);
  });

  // protects=mid-run sign-in and limit failures map to specific claim failure reasons instead of generic failed (B3a); fails_when=signed-out, plan-limit, or billing collapse into generic failed
  it("records specific failure reasons for mid-run signed-out, plan-limit, and billing failures", async () => {
    const cases: Array<{
      endReason: "signed-out" | "plan-limit" | "billing";
      claimReason: string;
      detail: string | null;
    }> = [
      { endReason: "signed-out", claimReason: "signed-out", detail: "Claude Code" },
      { endReason: "plan-limit", claimReason: "plan-limit", detail: "Claude Code" },
      { endReason: "billing", claimReason: "out-of-credit", detail: null },
    ];
    for (const each of cases) {
      const run = makeRunner(async () => ({ kind: "failed", reason: each.endReason }));
      const { core, mindId, ids, spans } = await setup({
        ownAi: run.adapter,
        sentences: [SPRING],
      });
      const blockId = ids[0];
      if (!blockId) throw new Error("Missing block id.");
      const res = await core.checkSentences({
        requestId: `req-mid-${each.endReason}`,
        mindId,
        from: { blockId, offset: 0 },
        to: { blockId, offset: SPRING.length },
        action: "check-against-documents",
      });
      expect(res).toMatchObject({ kind: "checked", sentences: 1, checked: 0 });
      expect(await spans()).toEqual([
        expect.objectContaining({
          state: "not-checked",
          reason: each.claimReason,
          detail: each.detail,
        }),
      ]);
    }
    for (const lang of ["en", "zh-CN"] as const) {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(lang, key, params);
      expect(reasonText(t, lang, "plan-limit", "Claude Code")).toBe(
        translate(lang, "agents.ownCheck.problem.plan-limit", { agent: "Claude Code" }),
      );
    }
  });

  // protects=when a connected own AI is present on disk but status fails (missing -> unreachable) or returns unsupported (check-unsupported), checkSentences returns own-ai-problem with that pairing instead of falling back to no-provider (#4278, #4260); fails_when=the call returns not-ready no-provider or reports missing
  it("returns unreachable or check-unsupported with the askable pairing when the own AI binary cannot run checks (#4278, #4260)", async () => {
    for (const [status, expectedProblem] of [
      [{ kind: "missing" }, "unreachable"],
      [{ kind: "unsupported" }, "check-unsupported"],
    ] as const) {
      const run = makeRunner(untilStopped, status, true);
      const { core, mindId, ids, spans } = await setup({
        ownAi: run.adapter,
        sentences: [SPRING],
      });
      const blockId = ids[0];
      if (!blockId) throw new Error("Missing block id.");
      const result = await core.checkSentences({
        requestId: `req-unable-${status.kind}`,
        mindId,
        from: { blockId, offset: 0 },
        to: { blockId, offset: SPRING.length },
        action: "check-against-documents",
      });
      expect(result).toMatchObject({
        kind: "own-ai-problem",
        problem: expectedProblem,
        pairing: expect.objectContaining({ client: "claude-code" }),
      });
      expect(run.runs).toHaveLength(0);
      expect(await spans()).toEqual([]);
    }
  });

  // protects=when the AI answers nothing-to-check on a plain narrowed single-sentence check, the skip is persisted for that sentence only and the runner is called once rather than looping 8 times (B3c); fails_when=orphansLeft re-runs the AI or wipes other sentences' mindCheck entries
  it("persists a narrowed nothing-to-check skip once without re-running the AI or touching other sentences", async () => {
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n, verdict: "nothing to check" }],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, client, ids, spans } = await setup({
      ownAi: run.adapter,
      sentences: [SPRING, "Thank you for reading."],
    });
    const blockId = ids[1];
    if (!blockId) throw new Error("Missing block id.");

    const result = await core.checkSentences({
      requestId: "req-nothing-to-check",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: "Thank you for reading.".length },
      action: "check-against-documents",
    });

    expect(result).toMatchObject({ kind: "checked", sentences: 1, checked: 0 });
    expect(run.runs).toHaveLength(1);
    expect(await spans()).toEqual([]);
    expect(mindCheckOf(client.doc)?.skipped).toHaveLength(1);
  });

  // protects=Search all Documents when a Document lies outside the AI's shared Folders marks the sentence beyond-reach with the AI's name rather than outside-scope (Small #1); fails_when=it marks outside-scope or fails generically
  it("marks beyond-reach with the AI name when Search all Documents reaches an unshared Folder", async () => {
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } });
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, ids, spans } = await setup({
      ownAi: run.adapter,
      claudeFolders: "coast",
      sentences: [ALPINE],
    });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    const result = await core.checkSentences({
      requestId: "req-beyond-reach",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: ALPINE.length },
      action: "check-against-documents",
      allDocuments: true,
    });

    expect(result).toMatchObject({ kind: "checked", sentences: 1, checked: 0 });
    expect(await spans()).toEqual([
      expect.objectContaining({
        text: ALPINE,
        state: "not-checked",
        reason: "beyond-reach",
        detail: "Claude Code",
      }),
    ]);
  });

  // protects=switching to Local mode in the middle of a sealed narrowed check fails the pending checking mark to local-mode instead of leaving it stuck checking (Small #4); fails_when=the sentence stays stuck in checking state
  it("fails the pending checking mark to local-mode when Local mode is switched on mid-run", async () => {
    let runStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      runStarted = resolve;
    });
    const run = makeRunner(async (_agent, request) => {
      runStarted();
      return untilStopped(_agent, request);
    });

    const { core, mindId, ids, spans } = await setup({
      ownAi: run.adapter,
      sentences: [SPRING],
    });
    const blockId = ids[0];
    if (!blockId) throw new Error("Missing block id.");

    const pending = core.checkSentences({
      requestId: "req-local-midrun",
      mindId,
      from: { blockId, offset: 0 },
      to: { blockId, offset: SPRING.length },
      action: "check-against-documents",
    });
    await started;
    await core.setLocalOnly(true);
    const result = await pending;

    expect(result).toEqual({ kind: "local-mode" });
    expect(await spans()).toEqual([
      expect.objectContaining({
        text: SPRING,
        state: "not-checked",
        reason: "local-mode",
      }),
    ]);
  });

  // protects=own-AI checks set citedCaseUnchecked when a cited court decision is missing from Documents and citedCaseFound when the opinion is held and cited (#4256); fails_when=outside-agent verdicts drop court-decision flags
  it("stamps citedCaseUnchecked and citedCaseFound on own-AI checks of court-decision sentences (#4256)", async () => {
    const missingCase = "See Hallmark Builders v. Rio Grande Supply, 512 S.W.3d 101 (Tex. 2017).";
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{
        task: string;
        sentences: { n: number; text: string }[];
        passages: { ref: string; text: string }[];
      }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      const sentence = given.sentences[0];
      if (!sentence) return { kind: "finished", reply: "" };
      if (sentence.text.includes("A supplier lien attaches")) {
        const handle = given.passages
          .map((p) => p.text.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0])
          .find(Boolean);
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [
              {
                n: sentence.n,
                verdict: "supported",
                ...(handle ? { cites: [handle] } : {}),
                explanation: "Opinion states this.",
              },
            ],
          },
        });
      } else {
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: sentence.n, verdict: "not found", explanation: "Not in Documents." }],
          },
        });
      }
      return { kind: "finished", reply: "" };
    });

    const missing = await setup({ ownAi: run.adapter, sentences: [missingCase] });
    const missingBlock = missing.ids[0];
    if (!missingBlock) throw new Error("Missing block id.");
    await missing.core.checkSentences({
      requestId: "req-case-missing",
      mindId: missing.mindId,
      from: { blockId: missingBlock, offset: 0 },
      to: { blockId: missingBlock, offset: missingCase.length },
      action: "check-against-documents",
    });
    expect(await missing.spans()).toEqual([
      expect.objectContaining({
        state: "unsupported",
        citedCaseUnchecked: true,
        citedCaseFound: false,
      }),
    ]);

    const heldCase =
      "A supplier lien attaches when the materials are delivered to the job site, see Hallmark Builders v. Rio Grande Supply, 512 S.W.3d 101 (Tex. 2017).";
    const held = await setup({ ownAi: run.adapter, sentences: [heldCase] });
    const opinionSources = await createSourceFolder();
    const opinionPath = await writeSourceFile(
      opinionSources,
      "Hallmark Builders v Rio Grande Supply.md",
      "# Hallmark Builders, Inc. v. Rio Grande Supply Co.\n\n512 S.W.3d 101 (Tex. 2017)\n\nA supplier lien attaches when the materials are delivered to the job site.\n",
    );
    const [opinionDoc] = await addAndProcess(held.core, [opinionPath]);
    if (opinionDoc) await held.core.assignDocumentGroup(opinionDoc.id, held.coast.id);
    const heldBlock = held.ids[0];
    if (!heldBlock) throw new Error("Missing block id.");
    await held.core.checkSentences({
      requestId: "req-case-held",
      mindId: held.mindId,
      from: { blockId: heldBlock, offset: 0 },
      to: { blockId: heldBlock, offset: heldCase.length },
      action: "check-against-documents",
    });
    expect(await held.spans()).toEqual([
      expect.objectContaining({
        state: "supported",
        citedCaseUnchecked: false,
        citedCaseFound: true,
      }),
    ]);
  });

  // protects=Check every sentence again (checkItem with again: true) re-checks already-checked sentences on the User's own AI instead of ending with 0 sentences; fails_when=again: true is dropped before check_mind_yourself's shared draw
  it("re-checks already-checked sentences on own AI when checkItem passes again: true", async () => {
    const drawnCounts: number[] = [];
    const run = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{
        task?: string;
        sentences?: Array<{ n: number; text: string }>;
      }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      const sentences = given.sentences ?? [];
      drawnCounts.push(sentences.length);
      if (given.task && sentences.length > 0) {
        const cite = await citeIn(agent, "spring tides", "Spring tides happen twice a month");
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: sentences.map((s) => ({
              n: s.n,
              verdict: "supported",
              cites: [cite],
              explanation: "Supported.",
            })),
          },
        });
      }
      return { kind: "finished", reply: "" };
    });

    const { core, mindId } = await setup({ ownAi: run.adapter, sentences: [SPRING] });
    const runOnce = async (again?: boolean) => {
      let resolveEnd!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveEnd = resolve;
      });
      const off = core.on("agents.ownCheck", (event) => {
        if (event.mindId === mindId) resolveEnd();
      });
      try {
        await core.checkItem({ item: { kind: "note", mindId }, ...(again && { again: true }) });
        await done;
      } finally {
        off();
      }
    };

    await runOnce();
    await runOnce();
    await runOnce(true);
    expect(drawnCounts).toEqual([1, 0, 1]);
  });
});
