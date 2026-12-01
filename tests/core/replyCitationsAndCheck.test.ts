/**
 * Note-input replies that answer from the User's Documents (#3889):
 * 1. Every Citation a reply carries is verified in core against its live Passage with no model
 *    turn: sentence handles (`cited: true`) and inline `[cite:passageId: quote]` tags land as
 *    found Citations; unfound or unknown Citations stay as `check: "not-found"` (never silently
 *    dropped, and never leaking out-of-scope Document info); non-Document replies carry none.
 * 2. Pressing Check runs the same sealed `check_mind_yourself` / `report_check` flow through the
 *    User's own AI on `reply:<turnId>` (with no built-in model set up), persists `ClaimCheck`
 *    marks + `MindCheckRun` into `own_ai_turns.check_doc`, survives restart, stops cleanly, and
 *    wipes `reply_citations`, `check_doc`, and `"check-result"` retention when the conversation is
 *    deleted.
 */

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { InvalidInputError } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  type AgentLaunch,
  CLAIM_CHECK_MARK,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  type NoteTurnEvent,
  type ReplyCheckEnd,
} from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { translate } from "../../src/shared/i18n";
import { checkKeyOf } from "../../src/shared/markKeys";
import { readMindCheck } from "../../src/shared/mindCheck";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const FERRY = "The ferry carried 212,000 passengers in 2025.";
const RAMP = "A second ramp at Kestrel Bay is scheduled for 2027.";
const SECRET = "Project Pelican budget is 9,400,000 pounds.";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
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

const refusal = (result: unknown): string => {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

const mindIdOf = (request: RunRequest) => request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";

function runner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      return act(await connectLegacyAgent(request.server as AgentLaunch), request);
    },
  };
  return { adapter, runs };
}

function gate() {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached = () => {};
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { shut, open: () => open(), at, reached: () => reached() };
}

/** Sets up two Folders ("Harbour" in scope, "Vault" out of scope), a Note, and Claude Code with no built-in model. */
async function setup(ownAi: OwnAiRunner) {
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const started = await startAgentsCore(
    checkingModel({}, []),
    { canvasFiles, ownAi },
    { modelSetUp: false },
  );
  const { core, dataDir } = started;
  const sources = await createSourceFolder();
  const [report, vaultDoc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Harbour Report.md",
      `# Harbour Report\n\n${FERRY}\n\n${RAMP}\n`,
    ),
    await writeSourceFile(sources, "Vault Memo.md", `# Vault Memo\n\n${SECRET}\n`),
  ]);
  if (!report || !vaultDoc) throw new Error("Documents weren't added.");
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
  await core.assignDocumentGroup(report.id, harbour.id);
  await core.assignDocumentGroup(vaultDoc.id, vault.id);
  await core.setAgentsEnabled(true);
  const claude = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [harbour.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Harbour notes", folderId: harbour.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note("Drafting the annual review.")]);
  await client.settled();

  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));
  const checks: ReplyCheckEnd[] = [];
  core.on("agents.replyCheck", (event) => checks.push(event));

  const waitForEndedTurn = (count = 1) =>
    expect
      .poll(() => turns.filter((each) => each.state !== "working").length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(count)
      .then(() => turns.filter((each) => each.state !== "working")[count - 1]);

  const vaultPassages = queryDatabase<{ id: string }>(
    dataDir,
    "SELECT id FROM passages WHERE document_id = ?",
    [vaultDoc.id],
  );
  const vaultPassageId = vaultPassages[0]?.id ?? "";

  return {
    ...started,
    core,
    dataDir,
    canvasFiles,
    report,
    vaultDoc,
    vaultPassageId,
    harbour,
    claude,
    mindId: mind.id,
    turns,
    checks,
    waitForEndedTurn,
  };
}

function readCheckMarks(bytes: Uint8Array) {
  const schema = getSchema(noteExtensions());
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bytes);
    const root = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(MIND_CONTENT_FIELD), schema);
    const marks: Record<string, unknown>[] = [];
    root.descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name === CLAIM_CHECK_MARK) marks.push(mark.attrs as Record<string, unknown>);
      }
    });
    const run = readMindCheck(doc.getMap(MIND_SETTINGS_FIELD));
    return { text: root.textContent, marks, run };
  } finally {
    doc.destroy();
  }
}

describe("Note-input reply Citations and on-press Check (#3889)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("verifies sentence handles and inline quotes against live Passages, keeps not-found chips without dropping or leaking out-of-scope Docs, and survives restart", async () => {
    let vaultPassageId = "";
    const run = runner(async (agent) => {
      const search = structured<{
        passages: { passageId: string; text: string }[];
      }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "ferry passengers ramp", cited: true },
        }),
      );
      const passage = search.passages[0];
      expect(passage).toBeDefined();
      const handleMatch = passage?.text.match(/(\[cite:[a-z0-9]{6}\.\d+\])\s*[^\n]*212,000/);
      const firstHandle = handleMatch?.[1] ?? "";
      expect(firstHandle).not.toBe("");
      return {
        kind: "finished",
        reply: [
          `The ferry carried 212,000 passengers in 2025. ${firstHandle}`,
          `The second ramp is due in 2027. [cite:${passage?.passageId ?? ""}: ${RAMP}]`,
          `Traffic doubled in 2026. [cite:${passage?.passageId ?? ""}: Traffic doubled in 2026.]`,
          "Unknown handle claim. [cite:zzzzzz.9]",
          `Out-of-scope claim. [cite:${vaultPassageId}: ${SECRET}]`,
          "Invented minted token ignored. [cite:k3x9a2b7]",
        ].join("\n\n"),
      };
    });

    const ctx = await setup(run.adapter);
    vaultPassageId = ctx.vaultPassageId;
    expect(vaultPassageId).not.toBe("");

    const start = await ctx.core.askInNote({
      mindId: ctx.mindId,
      words: "What does the report say about passengers and the ramp?",
    });
    expect(start.kind).toBe("started");
    const end = await ctx.waitForEndedTurn(1);
    expect(end?.state).toBe("landed");
    expect(end?.citations).toHaveLength(5);

    const byQuote = (fragment: string) =>
      end?.citations.find((each) => each.quote.includes(fragment));

    // 1. Sentence handle -> found
    expect(byQuote("212,000")?.citation).toMatchObject({
      check: "found",
      documentId: ctx.report.id,
      documentName: "Harbour Report",
    });
    // 2. Inline exact passage quote -> found
    expect(byQuote("scheduled for 2027")?.citation).toMatchObject({
      check: "found",
      documentId: ctx.report.id,
    });
    // 3. In-scope inline mismatched quote -> kept as not-found (never dropped!)
    const badInScope = byQuote("Traffic doubled in 2026.");
    expect(badInScope?.citation).toMatchObject({
      check: "not-found",
      documentId: ctx.report.id,
      documentName: "Harbour Report",
    });
    expect(badInScope?.token).toMatch(/^r[a-z0-9]{9}$/);
    // 4. Unknown sentence handle -> kept as not-found with empty documentId (no leak)
    const unknownHandle = end?.citations.find((each) => each.quote === "");
    expect(unknownHandle?.citation).toMatchObject({
      check: "not-found",
      documentId: "",
      documentName: "",
    });
    // 5. Out-of-scope inline passage quote -> kept as not-found with empty documentId (zero leak of Vault doc)
    const outOfScope = byQuote(SECRET);
    expect(outOfScope?.citation).toMatchObject({
      check: "not-found",
      documentId: "",
      documentName: "",
      passageId: "",
    });
    // 6. Invented 8-char minted-style token is NOT treated as a Citation
    expect(end?.citations.find((each) => each.token === "k3x9a2b7")).toBeUndefined();

    // Restart core on the same data folder and verify both minted and synthetic not-found Citations hydrate identically
    const turnId = end?.turnId ?? "";
    await ctx.core.close();

    const reopened = await startCore(ctx.dataDir, {
      canvasFiles: ctx.canvasFiles,
      ownAi: run.adapter,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const persisted = await reopened.noteTurnsForMind(ctx.mindId);
    const turn = persisted.find((each) => each.id === turnId);
    expect(turn?.citations).toHaveLength(5);
    expect(turn?.citations.filter((each) => each.citation.check === "found")).toHaveLength(2);
    expect(turn?.citations.filter((each) => each.citation.check === "not-found")).toHaveLength(3);
    expect(turn?.citations.find((each) => each.quote.includes(SECRET))?.citation).toMatchObject({
      check: "not-found",
      documentId: "",
    });
  });

  it("checks a cited reply on press via sealed CheckRun, lands ClaimCheck marks across restart, refuses other targets and uncited replies, and wipes on delete", async () => {
    let askCount = 0;
    let otherMindRefusal = "";
    const run = runner(async (agent, request) => {
      const targetId = mindIdOf(request);
      if (targetId.startsWith("reply:")) {
        // Sealed check run: trying to check the parent Note instead of `reply:<turnId>` must be refused.
        otherMindRefusal = refusal(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: ctx.mindId } }),
        );
        const given = structured<{
          task: string;
          sentences: { n: number; text: string }[];
        }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }));
        expect(given.sentences.length).toBeGreaterThanOrEqual(2);

        const found = structured<{
          passages: { passageId: string; text: string }[];
        }>(await agent.callTool({ name: "search", arguments: { query: "ferry passengers ramp" } }));
        const passage = found.passages[0];
        const cited = structured<{ citations: { cite?: string }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [{ passageId: passage?.passageId ?? "", quote: FERRY }],
            },
          }),
        );
        const token = cited.citations[0]?.cite ?? "";
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: targetId,
              task: given.task,
              results: given.sentences.map((sentence, index) => ({
                n: sentence.n,
                verdict: index === 0 ? "supported" : "contradicted",
                cites: [token],
                explanation:
                  index === 0 ? "The report gives 212,000." : "The report says 2027, not 2029.",
              })),
            },
          }),
        );
        return { kind: "finished", reply: "Checked." };
      }

      askCount += 1;
      if (askCount === 1) {
        return { kind: "finished", reply: "Hey! How can I help with your notes?" };
      }
      const search = structured<{
        passages: { passageId: string; text: string }[];
      }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "ferry passengers ramp", cited: true },
        }),
      );
      const text = search.passages[0]?.text ?? "";
      const s1 = text.match(/(\[cite:[a-z0-9]{6}\.\d+\])\s*[^\n]*212,000/)?.[1] ?? "";
      const s2 = text.match(/(\[cite:[a-z0-9]{6}\.\d+\])\s*[^\n]*2027/)?.[1] ?? "";
      return {
        kind: "finished",
        reply: `The ferry carried 212,000 passengers in 2025. ${s1} The second ramp opens in 2029. ${s2}`,
      };
    });

    const ctx = await setup(run.adapter);

    // 1. Non-Document reply carries no Citations and cannot be checked.
    await ctx.core.askInNote({ mindId: ctx.mindId, words: "hey" });
    const greeting = await ctx.waitForEndedTurn(1);
    expect(greeting?.citations).toEqual([]);
    expect(greeting?.checkDoc).toBeNull();
    await expect(ctx.core.checkReplyWithOwnAi(greeting?.turnId ?? "")).rejects.toThrow(
      InvalidInputError,
    );
    expect(run.runs).toHaveLength(1);

    // 2. Cited reply carries Citations, nothing checked automatically (ADR-0032).
    await ctx.core.askInNote({
      mindId: ctx.mindId,
      words: "Summarize passengers and ramp timeline",
    });
    const citedTurn = await ctx.waitForEndedTurn(2);
    expect(citedTurn?.citations).toHaveLength(2);
    expect(citedTurn?.checkDoc).toBeNull();
    expect(run.runs).toHaveLength(2);

    // 3. Pressing Check starts the sealed check run on `reply:<turnId>`.
    const started = await ctx.core.checkReplyWithOwnAi(citedTurn?.turnId ?? "");
    expect(started).toMatchObject({ kind: "started", pairing: { id: ctx.claude.pairing.id } });
    await expect.poll(() => ctx.checks.length, { timeout: 5_000 }).toBe(1);
    expect(ctx.checks[0]).toMatchObject({
      turnId: citedTurn?.turnId,
      conversationId: citedTurn?.conversationId,
      mindId: ctx.mindId,
      outcome: "landed",
      problem: null,
    });
    expect(otherMindRefusal).not.toBe("");

    // Updated agents.noteTurn carries persisted checkDoc bytes with both ClaimCheck marks & MindCheckRun.
    const checkedEvent = [...ctx.turns]
      .reverse()
      .find((each) => each.turnId === citedTurn?.turnId && each.checkDoc !== null);
    expect(checkedEvent?.checkDoc).toBeInstanceOf(Uint8Array);
    const decoded = readCheckMarks(checkedEvent?.checkDoc as Uint8Array);
    expect(decoded.marks.map((mark) => mark.state)).toEqual(["supported", "contradicted"]);
    expect(decoded.run).not.toBeNull();
    expect(decoded.run?.stop).toBeNull();

    // Evidence retention was created for `reply:<turnId>`.
    const retentionsBefore = queryDatabase<{ owner_id: string }>(
      ctx.dataDir,
      "SELECT owner_id FROM retained_versions WHERE kind = 'check-result' AND owner_id = ? AND deleted_at IS NULL",
      [`reply:${citedTurn?.turnId ?? ""}`],
    );
    expect(retentionsBefore.length).toBeGreaterThan(0);

    // 4. Restart persists checkDoc and citations identically.
    const conversationId = citedTurn?.conversationId ?? "";
    const turnId = citedTurn?.turnId ?? "";
    await ctx.core.close();

    const reopened = await startCore(ctx.dataDir, {
      canvasFiles: ctx.canvasFiles,
      ownAi: run.adapter,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const persisted = (await reopened.noteTurnsForMind(ctx.mindId)).find(
      (each) => each.id === turnId,
    );
    expect(persisted?.citations).toHaveLength(2);
    expect(persisted?.checkDoc).toBeInstanceOf(Uint8Array);
    const afterRestart = readCheckMarks(persisted?.checkDoc as Uint8Array);
    expect(afterRestart.marks.map((mark) => mark.state)).toEqual(["supported", "contradicted"]);

    // 5. Deleting the conversation wipes reply_citations, check_doc, and releases evidence retentions.
    await reopened.deleteNoteConversation(conversationId);
    const rows = queryDatabase<{ reply_citations: string; check_doc: Uint8Array | null }>(
      ctx.dataDir,
      "SELECT reply_citations, check_doc FROM own_ai_turns WHERE id = ?",
      [turnId],
    );
    expect(rows).toEqual([{ reply_citations: "[]", check_doc: null }]);
    const retentionsAfter = queryDatabase<{ owner_id: string }>(
      ctx.dataDir,
      "SELECT owner_id FROM retained_versions WHERE kind = 'check-result' AND owner_id = ? AND deleted_at IS NULL",
      [`reply:${turnId}`],
    );
    expect(retentionsAfter).toEqual([]);
  });

  // protects=a request the run's limit ended with work still in the background keeps the words it had read as a reply that can be checked like any other, its Citations live; one the limit ended before any words has nothing to check (#3903); fails_when=the kept words lose their Citations or refuse the check, or an empty end can be checked
  it("lets the words a request kept at the run's limit be checked, and nothing when it kept none", async () => {
    let asked = 0;
    const run = runner(async (agent, request) => {
      if (mindIdOf(request).startsWith("reply:")) return { kind: "finished", reply: "Checked." };
      asked += 1;
      if (asked === 2) return { kind: "finished", reply: "", backgroundStopped: true };
      const search = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "ferry passengers ramp", cited: true },
        }),
      );
      const text = search.passages[0]?.text ?? "";
      const s1 = text.match(/(\[cite:[a-z0-9]{6}\.\d+\])\s*[^\n]*212,000/)?.[1] ?? "";
      const s2 = text.match(/(\[cite:[a-z0-9]{6}\.\d+\])\s*[^\n]*2027/)?.[1] ?? "";
      return {
        kind: "finished",
        reply: `The ferry carried 212,000 passengers in 2025. ${s1} The second ramp opens in 2027. ${s2}`,
        backgroundStopped: true,
      };
    });
    const ctx = await setup(run.adapter);

    await ctx.core.askInNote({ mindId: ctx.mindId, words: "start the preview, then summarise" });
    const kept = await ctx.waitForEndedTurn(1);
    expect(kept).toMatchObject({ state: "failed", problem: "background-stopped" });
    expect(kept?.citations.map((each) => each.citation.check)).toEqual(["found", "found"]);
    await expect(ctx.core.checkReplyWithOwnAi(kept?.turnId ?? "")).resolves.toMatchObject({
      kind: "started",
    });
    await expect.poll(() => ctx.checks.length, { timeout: 5_000 }).toBe(1);

    await ctx.core.askInNote({ mindId: ctx.mindId, words: "start the preview again" });
    const none = await ctx.waitForEndedTurn(2);
    expect(none).toMatchObject({
      state: "failed",
      problem: "background-stopped",
      reply: "",
      citations: [],
    });
    await expect(ctx.core.checkReplyWithOwnAi(none?.turnId ?? "")).rejects.toThrow(
      InvalidInputError,
    );
  });

  it("stops an active reply check cleanly via stopReplyCheck", async () => {
    const checkStarted = gate();
    const run = runner(async (agent, request) => {
      const targetId = mindIdOf(request);
      if (targetId.startsWith("reply:")) {
        checkStarted.reached();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "" };
      }
      const search = structured<{
        passages: { text: string }[];
      }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "ferry passengers", cited: true },
        }),
      );
      const s1 = search.passages[0]?.text.match(/\[cite:[a-z0-9]{6}\.\d+\]/)?.[0] ?? "";
      return { kind: "finished", reply: `${FERRY} ${s1}` };
    });

    const ctx = await setup(run.adapter);
    await ctx.core.askInNote({ mindId: ctx.mindId, words: "How many passengers?" });
    const turn = await ctx.waitForEndedTurn(1);
    const started = await ctx.core.checkReplyWithOwnAi(turn?.turnId ?? "");
    expect(started.kind).toBe("started");
    await checkStarted.at;

    await ctx.core.stopReplyCheck(turn?.turnId ?? "");
    await expect.poll(() => ctx.checks.length, { timeout: 5_000 }).toBe(1);
    expect(ctx.checks[0]).toMatchObject({
      turnId: turn?.turnId,
      outcome: "stopped",
      problem: null,
    });
  });

  // protects=a check_mind_yourself or report_check call on reply:<turnId> heard after Stop is refused with StoppedCall, writes no checkDoc, and leaves no activity line (#3885, #3889); fails_when=a stopped reply check writes marks or logs an activity row after Stop
  it("refuses reply-check calls heard after Stop with no checkDoc written and no activity line", async () => {
    const readyToStop = gate();
    let lateReportRefusal = "";
    let lateCheckRefusal = "";
    const run = runner(async (agent, request) => {
      const targetId = mindIdOf(request);
      if (targetId.startsWith("reply:")) {
        const task = structured<{
          task: string;
          sentences: { n: number; text: string }[];
        }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: targetId },
          }),
        );
        const search = structured<{ passages: { text: string }[] }>(
          await agent.callTool({
            name: "search",
            arguments: { query: "ferry passengers", cited: true },
          }),
        );
        const s1 = search.passages[0]?.text.match(/\[cite:[a-z0-9]{6}\.\d+\]/)?.[0] ?? "";
        readyToStop.reached();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        // Call both report_check and check_mind_yourself after Stop while the connection is still closing.
        lateReportRefusal = refusal(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: targetId,
              task: task.task,
              results: [
                {
                  n: task.sentences[0]?.n ?? 1,
                  verdict: "supported",
                  cites: [s1],
                },
              ],
            },
          }),
        );
        lateCheckRefusal = refusal(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: targetId },
          }),
        );
        return { kind: "finished", reply: "" };
      }
      const search = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "ferry passengers", cited: true },
        }),
      );
      const s1 = search.passages[0]?.text.match(/\[cite:[a-z0-9]{6}\.\d+\]/)?.[0] ?? "";
      return { kind: "finished", reply: `${FERRY} ${s1}` };
    });

    const ctx = await setup(run.adapter);
    await ctx.core.askInNote({ mindId: ctx.mindId, words: "How many passengers?" });
    const turn = await ctx.waitForEndedTurn(1);
    const turnId = turn?.turnId ?? "";

    const started = await ctx.core.checkReplyWithOwnAi(turnId);
    expect(started.kind).toBe("started");
    await readyToStop.at;

    await ctx.core.stopReplyCheck(turnId);
    await expect.poll(() => ctx.checks.length, { timeout: 5_000 }).toBe(1);
    expect(ctx.checks[0]).toMatchObject({
      turnId,
      outcome: "stopped",
      problem: null,
    });
    expect(lateReportRefusal).toBe(translate("en", "agents.problem.stopped"));
    expect(lateCheckRefusal).toBe(translate("en", "agents.problem.stopped"));

    const persisted = (await ctx.core.noteTurnsForMind(ctx.mindId)).find(
      (each) => each.id === turnId,
    );
    expect(persisted?.checkDoc).toBeNull();

    const activity = await ctx.core.listAgentActivity(ctx.claude.pairing.id);
    expect(activity.filter((each) => each.tool === "report_check")).toEqual([]);
    expect(activity.filter((each) => each.tool === "check_mind_yourself")).toHaveLength(1);
  });

  it("retains old Document versions quoted by a landed reply across restart until the conversation is deleted (#3889)", async () => {
    const run = runner(async (agent) => {
      const search = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "ferry passengers", cited: true },
        }),
      );
      const s1 = search.passages[0]?.text.match(/\[cite:[a-z0-9]{6}\.\d+\]/)?.[0] ?? "";
      return { kind: "finished", reply: `${FERRY} ${s1}` };
    });

    const ctx = await setup(run.adapter);
    const originalHash = ctx.report.contentHash;
    await ctx.core.askInNote({ mindId: ctx.mindId, words: "How many passengers?" });
    const turn = await ctx.waitForEndedTurn(1);
    expect(turn?.citations).toHaveLength(1);
    const conversationId = turn?.conversationId ?? "";

    // Modify the cited Document on disk and reconcile so a newer contentHash exists alongside the old version.
    await writeFile(
      ctx.report.path,
      "# Harbour Report\n\nUpdated ferry figures: 250,000 passengers in 2026.\n",
    );
    await ctx.core.reconcileDocuments();
    const [updated] = await waitForProcessing(ctx.core, [ctx.report.id]);
    expect(updated?.contentHash).not.toBe(originalHash);
    await ctx.core.close();

    // First restart: the landed reply still cites originalHash, so startup GC must keep its old version.
    const reopened = await startCore(ctx.dataDir, {
      canvasFiles: ctx.canvasFiles,
      ownAi: run.adapter,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const versionsWhileKept = queryDatabase<{ content_hash: string }>(
      ctx.dataDir,
      "SELECT DISTINCT content_hash FROM passages WHERE document_id = ?",
      [ctx.report.id],
    ).map((row) => row.content_hash);
    expect(versionsWhileKept).toContain(originalHash);

    // Deleting the conversation releases the reply's citation, so the next restart collects originalHash.
    await reopened.deleteNoteConversation(conversationId);
    await reopened.close();

    const afterDelete = await startCore(ctx.dataDir, {
      canvasFiles: ctx.canvasFiles,
      ownAi: run.adapter,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const versionsAfterDelete = queryDatabase<{ content_hash: string }>(
      ctx.dataDir,
      "SELECT DISTINCT content_hash FROM passages WHERE document_id = ?",
      [ctx.report.id],
    ).map((row) => row.content_hash);
    expect(versionsAfterDelete).not.toContain(originalHash);
    await afterDelete.close();
  });

  it("lands file-path [cite:/path/file: quote] tags as cant-check rather than not-found and persists them across restart (#3889)", async () => {
    const run = runner(async () => ({
      kind: "finished",
      reply: `External note claim. [cite:/tmp/harbour-notes.md: ${FERRY}]`,
    }));

    const ctx = await setup(run.adapter);
    await ctx.core.askInNote({ mindId: ctx.mindId, words: "Cite from a local file" });
    const end = await ctx.waitForEndedTurn(1);
    expect(end?.state).toBe("landed");
    expect(end?.citations).toHaveLength(1);
    expect(end?.citations[0]?.citation).toMatchObject({
      check: "cant-check",
      checkReason: null,
      documentId: "",
      documentName: "",
      quote: FERRY,
    });

    const turnId = end?.turnId ?? "";
    await ctx.core.close();

    const reopened = await startCore(ctx.dataDir, {
      canvasFiles: ctx.canvasFiles,
      ownAi: run.adapter,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const persisted = (await reopened.noteTurnsForMind(ctx.mindId)).find(
      (each) => each.id === turnId,
    );
    expect(persisted?.citations).toHaveLength(1);
    expect(persisted?.citations[0]?.citation).toMatchObject({
      check: "cant-check",
      checkReason: null,
      documentId: "",
      quote: FERRY,
    });
    await reopened.close();
  });

  it("retains Document versions for ClaimCheck marks copied from a checked reply into a Note even after the conversation is deleted (#3889)", async () => {
    const run = runner(async (agent, request) => {
      const targetId = mindIdOf(request);
      if (targetId.startsWith("reply:")) {
        const given = structured<{
          task: string;
          sentences: { n: number; text: string }[];
        }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }));
        const found = structured<{ passages: { passageId: string; text: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "ferry passengers" } }),
        );
        const cited = structured<{ citations: { cite?: string }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: [{ passageId: found.passages[0]?.passageId ?? "", quote: FERRY }],
            },
          }),
        );
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: targetId,
              task: given.task,
              results: given.sentences.map((sentence) => ({
                n: sentence.n,
                verdict: "supported",
                cites: [cited.citations[0]?.cite ?? ""],
                explanation: "Confirmed in Harbour Report.",
              })),
            },
          }),
        );
        return { kind: "finished", reply: "Checked." };
      }
      const search = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "ferry passengers", cited: true },
        }),
      );
      const s1 = search.passages[0]?.text.match(/\[cite:[a-z0-9]{6}\.\d+\]/)?.[0] ?? "";
      return { kind: "finished", reply: `${FERRY} ${s1}` };
    });

    const ctx = await setup(run.adapter);
    const originalHash = ctx.report.contentHash;
    await ctx.core.askInNote({ mindId: ctx.mindId, words: "How many passengers?" });
    const turn = await ctx.waitForEndedTurn(1);
    const conversationId = turn?.conversationId ?? "";

    const started = await ctx.core.checkReplyWithOwnAi(turn?.turnId ?? "");
    expect(started.kind).toBe("started");
    await expect.poll(() => ctx.checks.length, { timeout: 5_000 }).toBe(1);
    const checkedEvent = [...ctx.turns]
      .reverse()
      .find((each) => each.turnId === turn?.turnId && each.checkDoc !== null);
    expect(checkedEvent?.checkDoc).toBeInstanceOf(Uint8Array);

    // Copy the checked reply's ClaimCheck marks into the Note without any Citation nodes, as
    // happens when the User puts a checked reply in the Note and later removes the conversation.
    const decoded = readCheckMarks(checkedEvent?.checkDoc as Uint8Array);
    expect(decoded.marks.length).toBeGreaterThan(0);
    const noteClient = await connectToMind(ctx.core, ctx.mindId);
    noteClient.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      text.insert(0, FERRY, {
        [`${CLAIM_CHECK_MARK}--carried1`]: {
          ...decoded.marks[0],
          id: "carried-claim-1",
        },
      });
      p.insert(0, [text]);
      noteClient.blocks.insert(noteClient.blocks.length, [p]);
    });
    await noteClient.settled();

    // Deleting the conversation releases `reply:<turnId>`; only the Note's own `check-result`
    // retention keeps `originalHash` alive after the Document changes on disk.
    await expect
      .poll(
        () =>
          queryDatabase<{ content_hash: string }>(
            ctx.dataDir,
            "SELECT content_hash FROM retained_versions WHERE kind = 'check-result' AND owner_id = ? AND deleted_at IS NULL",
            [ctx.mindId],
          ).map((row) => row.content_hash),
        { timeout: 5_000 },
      )
      .toContain(originalHash);
    await ctx.core.deleteNoteConversation(conversationId);
    const noteRetentions = queryDatabase<{ owner_id: string; content_hash: string }>(
      ctx.dataDir,
      "SELECT owner_id, content_hash FROM retained_versions WHERE kind = 'check-result' AND owner_id = ? AND deleted_at IS NULL",
      [ctx.mindId],
    );
    expect(noteRetentions.map((row) => row.content_hash)).toContain(originalHash);

    await writeFile(
      ctx.report.path,
      "# Harbour Report\n\nUpdated ferry figures: 260,000 passengers in 2026.\n",
    );
    await ctx.core.reconcileDocuments();
    const [updated] = await waitForProcessing(ctx.core, [ctx.report.id]);
    expect(updated?.contentHash).not.toBe(originalHash);
    await ctx.core.close();

    const reopened = await startCore(ctx.dataDir, {
      canvasFiles: ctx.canvasFiles,
      ownAi: run.adapter,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const versionsAfterRestart = queryDatabase<{ content_hash: string }>(
      ctx.dataDir,
      "SELECT DISTINCT content_hash FROM passages WHERE document_id = ?",
      [ctx.report.id],
    ).map((row) => row.content_hash);
    expect(versionsAfterRestart).toContain(originalHash);
    await reopened.close();
  });

  it("still saves a Note, preserves existing retention, and logs a warning when a ClaimCheck mark holds invalid retention evidence (#3889)", async () => {
    const run = runner(async () => ({ kind: "finished", reply: "" }));
    const ctx = await setup(run.adapter);
    const originalHash = ctx.report.contentHash;
    const noteClient = await connectToMind(ctx.core, ctx.mindId);

    const validEvidence = {
      passageId: null,
      documentId: ctx.report.id,
      documentName: "Harbour Report",
      contentHash: originalHash,
      pageFrom: null,
      pageTo: null,
      location: null,
      quote: FERRY,
      check: "found",
      checkReason: null,
    };
    const baseMark = {
      request: "req-1",
      action: "find-support",
      state: "supported",
      text: FERRY,
      scope: { folderId: ctx.harbour.id, widened: false },
      versions: [{ documentId: ctx.report.id, contentHash: originalHash }],
      excluded: [],
      checkedAt: "2026-01-01T00:00:00.000Z",
    };

    noteClient.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      text.insert(0, FERRY, {
        [checkKeyOf("valid-claim-1")]: {
          ...baseMark,
          id: "valid-claim-1",
          evidence: validEvidence,
        },
      });
      p.insert(0, [text]);
      noteClient.blocks.insert(noteClient.blocks.length, [p]);
    });
    await noteClient.settled();

    const retainedBefore = queryDatabase<{ content_hash: string }>(
      ctx.dataDir,
      "SELECT content_hash FROM retained_versions WHERE kind = 'check-result' AND owner_id = ? AND deleted_at IS NULL",
      [ctx.mindId],
    ).map((row) => row.content_hash);
    expect(retainedBefore).toContain(originalHash);

    const unsavedEvents: unknown[] = [];
    ctx.core.on("minds.unsaved", (state) => {
      if (state) unsavedEvents.push(state);
    });

    const savedWithBadMark = "User text saved alongside invalid check evidence.";
    noteClient.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      text.insert(0, savedWithBadMark, {
        [checkKeyOf("bad-claim-1")]: {
          ...baseMark,
          id: "bad-claim-1",
          evidence: {
            ...validEvidence,
            pageFrom: 0,
            pageTo: 0,
          },
        },
      });
      p.insert(0, [text]);
      noteClient.blocks.insert(noteClient.blocks.length, [p]);
    });
    await noteClient.settled();

    const followUpText = "Follow-up edit still saves.";
    noteClient.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      p.insert(0, [new Y.XmlText(followUpText)]);
      noteClient.blocks.insert(noteClient.blocks.length, [p]);
    });
    await noteClient.settled();

    expect(unsavedEvents).toEqual([]);
    expect(ctx.log.lines).toContain(
      `warn checks.retainEvidence.skipped ${JSON.stringify({
        mindId: ctx.mindId,
        markId: "bad-claim-1",
        documentId: ctx.report.id,
        pageFrom: 0,
        pageTo: 0,
        reason: "Retained Units are a first and a last Unit number, from 1, or both null.",
      })}`,
    );

    const retainedAfter = queryDatabase<{ content_hash: string }>(
      ctx.dataDir,
      "SELECT content_hash FROM retained_versions WHERE kind = 'check-result' AND owner_id = ? AND deleted_at IS NULL",
      [ctx.mindId],
    ).map((row) => row.content_hash);
    expect(retainedAfter).toContain(originalHash);

    await ctx.core.close();

    const reopened = await startCore(ctx.dataDir, {
      canvasFiles: ctx.canvasFiles,
      ownAi: run.adapter,
      agents: await agentsAdapter(ctx.dataDir),
    });
    const { state } = await reopened.openMind(ctx.mindId);
    const decoded = readCheckMarks(state);
    expect(decoded.text).toContain(savedWithBadMark);
    expect(decoded.text).toContain(followUpText);
    await reopened.close();
  });

  // protects=#3906 Check on a reply while its Note's Documents are still being read says so and starts nothing, then checks the reply once they are read; fails_when=the User's own AI is started only to be refused, and the reply ends on "finished without marking this note"
  it("says a reply's Documents are still being read, starts nothing, and checks it once they are", async () => {
    const given: string[] = [];
    const run = runner(async (agent, request) => {
      const targetId = mindIdOf(request);
      if (!targetId.startsWith("reply:")) {
        return { kind: "finished", reply: `${FERRY} [cite:zzzzzz.9]` };
      }
      const result = (await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: targetId },
      })) as { isError?: boolean; content?: { text?: string }[] };
      given.push(result.isError ? `refused: ${result.content?.[0]?.text ?? ""}` : "given");
      return { kind: "finished", reply: "Checked." };
    });
    const { promise: readingHeldUntil, resolve: release } = Promise.withResolvers<void>();
    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { canvasFiles, ownAi: run.adapter, readingHeldUntil },
      { modelSetUp: false },
    );
    const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const sources = await createSourceFolder();
    const { documents } = await core.addDocuments(
      [await writeSourceFile(sources, "Harbour Report.md", `# Harbour Report\n\n${FERRY}\n`)],
      { groupId: harbour.id },
    );
    const [report] = documents;
    if (!report) throw new Error("The Document wasn't added.");
    await core.setAgentsEnabled(true);
    const claude = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [harbour.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Harbour notes", folderId: harbour.id });
    const turns: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => turns.push(event));
    const checks: ReplyCheckEnd[] = [];
    core.on("agents.replyCheck", (event) => checks.push(event));
    const ended = () => turns.find((each) => each.state !== "working");

    await core.askInNote({ mindId: mind.id, words: "How many passengers did the ferry carry?" });
    await expect.poll(ended, { timeout: 5_000 }).toBeDefined();
    const turnId = ended()?.turnId ?? "";
    expect(ended()?.citations).toHaveLength(1);

    expect(await core.checkReplyWithOwnAi(turnId)).toMatchObject({
      kind: "problem",
      pairing: { id: claude.pairing.id },
      problem: "reading",
    });
    expect(run.runs).toHaveLength(1);
    expect(translate("en", "agents.ownCheck.problem.reading")).toBe(
      "The Documents are still being read. Check again in a minute.",
    );

    release();
    await waitForProcessing(core, [report.id]);
    expect(await core.checkReplyWithOwnAi(turnId)).toMatchObject({ kind: "started" });
    await expect.poll(() => checks.length, { timeout: 5_000 }).toBe(1);
    expect(given).toEqual(["given"]);
    await core.close();
  });

  // protects=Reply Check runs and lands marks on OpenCode pairings instead of returning link/unavailable (#3967); fails_when=checkReplyWithOwnAi skips OpenCode
  it("runs sealed Reply Check on OpenCode pairings and lands marks (#3967)", async () => {
    const run = runner(async (agent, request) => {
      const targetId = mindIdOf(request);
      if (!targetId.startsWith("reply:")) {
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "ferry passengers" } }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: passages.map(({ passageId }) => ({ passageId, quote: FERRY })),
            },
          }),
        );
        const cite = citations.find((each) => each.cite !== null)?.cite ?? "";
        return { kind: "finished", reply: `${FERRY} ${cite}` };
      }
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }),
      );
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: "ferry passengers" } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: passages.map(({ passageId }) => ({ passageId, quote: FERRY })),
          },
        }),
      );
      const cite = citations.find((each) => each.cite !== null)?.cite ?? "";
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: targetId,
            task: given.task,
            results: given.sentences.map((s) => ({
              n: s.n,
              verdict: "supported",
              cites: [cite],
            })),
          },
        }),
      );
      return { kind: "finished", reply: "Checked." };
    });

    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { canvasFiles, ownAi: run.adapter },
      { modelSetUp: false },
    );
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const sources = await createSourceFolder();
    const [report] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour Report.md", `# Harbour Report\n\n${FERRY}\n`),
    ]);
    if (!report) throw new Error("Document missing.");
    await core.assignDocumentGroup(report.id, harbour.id);
    await core.setAgentsEnabled(true);
    const oc = await core.connectAgent({
      name: "OpenCode",
      client: "opencode",
      folderIds: [harbour.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "OpenCode Harbour", folderId: harbour.id });
    const turns: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => turns.push(event));
    const checks: ReplyCheckEnd[] = [];
    core.on("agents.replyCheck", (event) => checks.push(event));
    const ended = () => turns.find((each) => each.state !== "working");

    await core.askInNote({
      mindId: mind.id,
      words: "How many passengers did the ferry carry?",
      pairingId: oc.pairing.id,
    });
    await expect.poll(ended, { timeout: 5_000 }).toBeDefined();
    const turnId = ended()?.turnId ?? "";
    expect(ended()?.citations).toHaveLength(1);

    expect(await core.checkReplyWithOwnAi(turnId, oc.pairing.id)).toMatchObject({
      kind: "started",
      pairing: { id: oc.pairing.id, client: "opencode" },
    });
    await expect.poll(() => checks.length, { timeout: 5_000 }).toBe(1);
    expect(checks[0]).toMatchObject({
      turnId,
      pairingId: oc.pairing.id,
      outcome: "landed",
      problem: null,
    });
    await core.close();
  });
});
