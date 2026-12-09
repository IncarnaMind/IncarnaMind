/**
 * One-sentence checks routed to the User's own AI when no built-in model is set up (#4265):
 * Check now, Search all Documents, Check anyway on an opinion, and re-check after wording edits
 * narrow the same own-AI check pipeline to the chosen sentence(s) without starting a whole-Note
 * check, while profiles with a built-in model keep using it.
 */

import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { readOpinionSentences, writeOpinionSentences } from "../../src/shared/opinions";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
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
    choosesModes: (client: string) => client === "claude-code",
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
  sentences = [SPRING],
}: {
  ownAi?: OwnAiRunner;
  modelSetUp?: boolean;
  connectClaude?: boolean;
  sentences?: readonly string[];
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
    { canvasFiles, ...(ownAi && { ownAi }) },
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
      folderIds: [coast.id, ice.id],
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
      unsupportedWord: span.check.unsupported?.word ?? null,
      state: claimCheckShown(span.check, {
        footing: "not-yet-known",
        text: span.sentence.text,
        versions,
        folderId: coast.id,
        scope: null,
      }).state,
    }));
  };
  return { ...started, core, mindId: mind.id, client, ids, ownEnds, spans, modelCalls };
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
    let outOfFolderRefused = false;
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
      if (first.unconfirmed.includes(given.sentences[0]?.n ?? -1)) {
        outOfFolderRefused = true;
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: first.task ?? given.task,
              results: [
                {
                  n: given.sentences[0]?.n,
                  verdict: "not found",
                  explanation: "No Glacier document in this Folder.",
                },
              ],
            },
          }),
        );
      }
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
    expect(outOfFolderRefused).toBe(true);
    expect(inFolder).toMatchObject({ kind: "checked", checked: 1 });
    expect(await spans()).toEqual([
      expect.objectContaining({
        text: ALPINE,
        state: "unsupported",
        unsupportedWord: "not-found",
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
    expect(widened).toMatchObject({ kind: "checked", checked: 1 });
    expect(await spans()).toEqual([
      expect.objectContaining({ text: ALPINE, state: "supported", widened: true }),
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
});
