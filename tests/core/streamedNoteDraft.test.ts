/**
 * Core end-to-end streaming Note draft tests (#4046 Part 2): verifies through the core's public
 * interface (`core.noteDrafts()`, `"agents.noteDraft"`, `core.stopInNote`, `core.exportMind`,
 * `markdownToBlocks`, and real `createOwnAi` stream parsing) that streamed `propose_changes`
 * calls fill the Note incrementally without mutating Yjs/SQLite/exports, clear cleanly on Stop,
 * refusal, or version conflict, preserve Case 14 live-line labels, and meet the 100 ms cost bar
 * at 100,000 characters.
 */

import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import {
  type AgentLaunch,
  CITATION_NODE,
  type NoteDraftEvent,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createOwnAi } from "../../src/main/ownAi";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectModernAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { editMind, heading, note, readMind, writeMind } from "../helpers/minds";

interface Gate {
  readonly at: Promise<void>;
  readonly shut: Promise<void>;
  reached(): void;
  open(): void;
}

function gate(): Gate {
  let reach = () => {};
  let release = () => {};
  const at = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { at, shut, reached: () => reach(), open: () => release() };
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const convOf = (start: NoteRequestStart) =>
  start.kind === "started" || start.kind === "sent" ? start.conversationId : "";

const mindIdOf = (request: RunRequest) => request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

function scriptedRunner(
  act: (
    agent: Awaited<ReturnType<typeof connectModernAgent>>,
    request: RunRequest,
  ) => Promise<RunEnd>,
) {
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    purge: async () => true,
    async run(request) {
      const agent = await connectModernAgent(request.server as AgentLaunch);
      try {
        return await act(agent, request);
      } finally {
        await agent.close();
      }
    },
  };
  return adapter;
}

async function setupEnv(
  ownAi: OwnAiRunner,
  {
    readOnly = false,
    client = "claude-code",
  }: { readOnly?: boolean; client?: "claude-code" | "codex" | "opencode" } = {},
) {
  await buildAgentShim();
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [report] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Report.md",
      "# Report\n\nFerries carried 212,000 passengers.\n",
    ),
  ]);
  if (!report) throw new Error("Report missing.");
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(report.id, harbour.id);
  await core.setAgentsEnabled(true);
  const connected = await core.connectAgent({
    name: client === "codex" ? "Codex" : client === "opencode" ? "OpenCode" : "Claude Code",
    client,
    folderIds: [harbour.id],
    propose: !readOnly,
  });
  core.on("consent.requested", (request) => {
    if (client !== "claude-code") void core.respondToConsent(request.requestId, true);
  });
  const mind = await core.createMind({ title: "Ferry notes", folderId: harbour.id });
  const mindClient = await connectToMind(core, mind.id);
  await writeMind(mindClient, [
    note("Opening paragraph."),
    note("Second paragraph."),
    note("Third paragraph."),
  ]);
  onTestFinished(() => mindClient.doc.destroy());

  const drafts: NoteDraftEvent[] = [];
  const turns: NoteTurnEvent[] = [];
  let endedCount = 0;
  const waiters: { at: number; resolve: (turn: NoteTurnEvent) => void }[] = [];
  core.on("agents.noteDraft", (event) => drafts.push(event));
  core.on("agents.noteTurn", (event) => {
    turns.push(event);
    if (event.state !== "working") {
      endedCount += 1;
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w && endedCount >= w.at) {
          waiters.splice(i, 1);
          w.resolve(event);
        }
      }
    }
  });
  const ended = (at = 1) =>
    endedCount >= at
      ? Promise.resolve(turns.filter((t) => t.state !== "working")[at - 1])
      : new Promise<NoteTurnEvent>((resolve) => waiters.push({ at, resolve }));

  return {
    core,
    mindId: mind.id,
    harbourId: harbour.id,
    reportId: report.id,
    pairing: connected.pairing,
    mindClient,
    drafts,
    turns,
    ended,
  };
}

describe("Streamed Note drafts through Core (#4046 Part 2)", () => {
  // protects=markdownToBlocks with completeTableRows:true holds back incomplete trailing table rows until newline and renders completed rows whole (#4046); fails_when=a half-written pipe row appears in the table AST
  it("withholds incomplete trailing table rows until newline (Case 1)", () => {
    const partial = markdownToBlocks(
      "| Port | Trips |\n| --- | --- |\n| North | 900 |\n| South |",
      {
        streaming: true,
        completeTableRows: true,
      },
    );
    const table = partial.find((b) => b.type === "table");
    expect(table?.content).toHaveLength(2); // header + North row only; incomplete South held back

    const complete = markdownToBlocks(
      "| Port | Trips |\n| --- | --- |\n| North | 900 |\n| South | 800 |\n",
      { streaming: true, completeTableRows: true },
    );
    const fullTable = complete.find((b) => b.type === "table");
    expect(fullTable?.content).toHaveLength(3);

    const partialFullWidth = markdownToBlocks(
      "｜ 港口 ｜ 班次 ｜\n｜ --- ｜ --- ｜\n｜ 北港 ｜ 900 ｜\n｜ 南港 ｜",
      { streaming: true, completeTableRows: true },
    );
    const fwTable = partialFullWidth.find((b) => b.type === "table");
    expect(fwTable?.content).toHaveLength(2);

    const completeFullWidth = markdownToBlocks(
      "｜ 港口 ｜ 班次 ｜\n｜ --- ｜ --- ｜\n｜ 北港 ｜ 900 ｜\n｜ 南港 ｜ 800 ｜\n",
      { streaming: true, completeTableRows: true },
    );
    expect(completeFullWidth.find((b) => b.type === "table")?.content).toHaveLength(3);
  });

  // protects=Stop mid-write clears the live draft immediately and leaves Yjs, SQLite, and Word (.docx) export free of streamed text (#4046); fails_when=streamed text leaks into Word export mid-write or survives Stop
  it("clears draft immediately on Stop and never leaks streamed text into Word export (Cases 4, 5)", async () => {
    const streamed = gate();
    const stopped = gate();
    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );
      request.progress?.({ kind: "tool", name: "propose_changes" });
      request.progress?.({
        kind: "draft",
        callId: "call-stop",
        mindId: targetId,
        version: read.version,
        changes: [
          {
            index: 0,
            paragraph: "¶end+",
            textDelta: "SECRET_UNLANDED_DRAFT_TEXT",
          },
        ],
      });
      streamed.reached();
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      stopped.reached();
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, mindClient, drafts, ended } = await setupEnv(run);
    const start = await core.askInNote({ mindId, words: "add a conclusion" });
    await streamed.at;

    // Late-opening window calling core.noteDrafts() sees the in-progress snapshot (Case 4).
    const midSnapshots = await core.noteDrafts();
    expect(midSnapshots).toHaveLength(1);
    expect(midSnapshots[0]).toMatchObject({
      mindId,
      mode: "apply",
      parts: [
        { index: 0, anchor: { kind: "end" }, remove: false, text: "SECRET_UNLANDED_DRAFT_TEXT" },
      ],
    });

    // Exporting to Markdown and Word (.docx) MID-STREAM must contain ZERO streamed draft text (Case 5).
    const midExport = await core.exportMind(mindId, { format: "markdown" });
    expect(new TextDecoder().decode(midExport.data)).not.toContain("SECRET_UNLANDED_DRAFT_TEXT");
    const midDocx = await core.exportMind(mindId, { format: "docx" });
    const midWordXml = part(unzip(midDocx.data), "word/document.xml");
    expect(midWordXml).toContain("Opening paragraph.");
    expect(midWordXml).not.toContain("SECRET_UNLANDED_DRAFT_TEXT");

    // Stop mid-write clears immediately and leaves Note untouched.
    await core.stopInNote(convOf(start));
    await stopped.at;
    await ended(1);

    expect(await core.noteDrafts()).toEqual([]);
    expect(drafts.some((e) => e.kind === "clear" && e.mindId === mindId)).toBe(true);
    expect(readMind(mindClient).textContent).not.toContain("SECRET_UNLANDED_DRAFT_TEXT");
    const afterExport = await core.exportMind(mindId, { format: "markdown" });
    expect(new TextDecoder().decode(afterExport.data)).not.toContain("SECRET_UNLANDED_DRAFT_TEXT");
  });

  // protects=replaces and removes in same Note use mode:"apply", another User Note uses mode:"waiting", several changes in one call anchor sequentially, and live doing stays "Writing the change" for front drafts while preserving structured labels otherwise (#4046); fails_when=wrong mode, lost chained anchors, or leaked/wrong live labels
  it("resolves apply vs waiting modes, multi-change anchors, and Case 14 live-line labels (Cases 6, 7, 14)", async () => {
    const frontMid = gate();
    const frontRelease = gate();
    const otherMid = gate();
    const otherRelease = gate();
    let otherMindId = "";
    const run = scriptedRunner(async (agent, request) => {
      const frontId = mindIdOf(request);
      const readFront = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: frontId, named: true } }),
      );
      request.progress?.({ kind: "tool", name: "propose_changes" });
      request.progress?.({
        kind: "draft",
        callId: "c-front",
        mindId: frontId,
        version: readFront.version,
        changes: [
          { index: 0, paragraph: "¶1", textDelta: "Revised opening." },
          { index: 1, paragraph: "¶2", remove: true },
          { index: 2, paragraph: "¶3+", textDelta: "Inserted fourth." },
          { index: 3, paragraph: "¶+", textDelta: "Chained fifth." },
        ],
      });
      // Writing progress while front draft is active keeps "Writing the change" (Case 14).
      request.progress?.({ kind: "writing", tool: "propose_changes", text: "raw snippet" });
      frontMid.reached();
      await frontRelease.shut;
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: frontId,
          version: readFront.version,
          changes: [
            { paragraph: "¶1", text: "Revised opening." },
            { paragraph: "¶2", remove: true },
            { paragraph: "¶3+", text: "Inserted fourth." },
            { paragraph: "¶+", text: "Chained fifth." },
          ],
        },
      });

      // Now stream into ANOTHER User Note (not the front Note) -> waiting mode!
      const readOther = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: otherMindId, named: true },
        }),
      );
      request.progress?.({ kind: "tool", name: "propose_changes" });
      request.progress?.({
        kind: "draft",
        callId: "c-other",
        mindId: otherMindId,
        version: readOther.version,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Proposed edit in other Note." }],
      });
      otherMid.reached();
      await otherRelease.shut;
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: otherMindId,
          version: readOther.version,
          changes: [{ paragraph: "¶1", text: "Proposed edit in other Note." }],
        },
      });

      // create_mind keeps open-on-land and structured label (no draft emitted).
      request.progress?.({ kind: "tool", name: "create_mind" });
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Brand New Note", markdown: "Created whole." },
      });
      return { kind: "finished", reply: "Updated both notes and created a new one." };
    });

    const { core, mindId, harbourId, drafts, turns, ended } = await setupEnv(run);
    const other = await core.createMind({ title: "Other user note", folderId: harbourId });
    otherMindId = other.id;
    const otherClient = await connectToMind(core, other.id);
    await writeMind(otherClient, [note("User owned paragraph.")]);
    onTestFinished(() => otherClient.doc.destroy());

    await core.askInNote({ mindId, words: "update both notes" });
    await frontMid.at;

    const frontSnaps = await core.noteDrafts();
    expect(frontSnaps).toHaveLength(1);
    expect(frontSnaps[0]?.mode).toBe("apply");
    expect(frontSnaps[0]?.parts).toHaveLength(4);
    expect(frontSnaps[0]?.parts[0]?.anchor.kind).toBe("replace");
    expect(frontSnaps[0]?.parts[1]?.remove).toBe(true);
    expect(frontSnaps[0]?.parts[2]?.anchor.kind).toBe("after");
    expect(frontSnaps[0]?.parts[3]?.anchor).toEqual(frontSnaps[0]?.parts[2]?.anchor);
    // Live line while front draft streams: "Writing the change" with empty raw text (Case 14).
    await expect
      .poll(() => turns.filter((t) => t.state === "working").at(-1)?.doing)
      .toEqual({ kind: "writing", tool: "propose_changes", text: "" });
    frontRelease.open();

    await otherMid.at;
    const otherSnaps = await core.noteDrafts();
    expect(otherSnaps).toHaveLength(1);
    expect(otherSnaps[0]).toMatchObject({ mindId: otherMindId, mode: "waiting" });
    otherRelease.open();

    await ended(1);
    expect(drafts.some((e) => e.kind === "landing" && e.mindId === mindId)).toBe(true);
    expect(drafts.some((e) => e.kind === "landing" && e.mindId === otherMindId)).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);
  });

  // protects=read-only pairings and out-of-scope Notes emit zero drafts; version conflicts and failed calls clear drafts with zero mutation; non-streamed OpenCode/Codex calls emit zero draft events (#4046); fails_when=unauthorized/failed drafts linger or non-streamed calls emit draft events
  it("refuses read-only/out-of-scope drafts, clears on version conflict, and leaves non-streamed calls unchanged (Cases 9, 10, 12)", async () => {
    // 1. Read-only pairing: draws nothing.
    const roRun = scriptedRunner(async (_agent, request) => {
      request.progress?.({
        kind: "draft",
        callId: "c-ro",
        mindId: mindIdOf(request),
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Should not draw." }],
      });
      return { kind: "finished", reply: "Read only." };
    });
    const roEnv = await setupEnv(roRun, { readOnly: true });
    await roEnv.core.askInNote({ mindId: roEnv.mindId, words: "try writing" });
    await roEnv.ended(1);
    expect(roEnv.drafts).toEqual([]);

    // 2. Out-of-scope Note draws nothing; version conflict clears draft cleanly (Cases 9, 10).
    let secretMindId = "";
    const editedByUser = gate();
    const streamReady = gate();
    const conflictRun = scriptedRunner(async (agent, request) => {
      const frontId = mindIdOf(request);
      // Out-of-scope Note -> silently ignored, zero draft events.
      request.progress?.({
        kind: "draft",
        callId: "c-secret",
        mindId: secretMindId,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Secret leak?" }],
      });
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: frontId, named: true } }),
      );
      request.progress?.({
        kind: "draft",
        callId: "c-conflict",
        mindId: frontId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Stale replacement." }],
      });
      streamReady.reached();
      await editedByUser.shut;
      // Call fails with version conflict -> draft must clear cleanly!
      const res = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: frontId,
          version: read.version,
          changes: [{ paragraph: "¶2", text: "Stale replacement." }],
        },
      })) as { isError?: boolean };
      expect(res.isError).toBe(true);
      return { kind: "finished", reply: "The note changed while I was writing." };
    });
    const conflictEnv = await setupEnv(conflictRun);
    const privateFolder = await conflictEnv.core.createLibraryGroup({
      name: "Private",
      description: "",
    });
    const secretMind = await conflictEnv.core.createMind({
      title: "Private note",
      folderId: privateFolder.id,
    });
    secretMindId = secretMind.id;

    await conflictEnv.core.askInNote({ mindId: conflictEnv.mindId, words: "rewrite paragraph 2" });
    await streamReady.at;
    expect(conflictEnv.drafts.some((e) => e.mindId === secretMindId)).toBe(false);
    expect(await conflictEnv.core.noteDrafts()).toHaveLength(1);

    // User edits the Note while the AI is streaming -> version changes!
    await writeMind(conflictEnv.mindClient, [
      note("Opening paragraph."),
      note("User changed everything here."),
    ]);
    editedByUser.open();
    await conflictEnv.ended(1);
    expect(await conflictEnv.core.noteDrafts()).toEqual([]);
    expect(
      conflictEnv.drafts.some((e) => e.kind === "clear" && e.mindId === conflictEnv.mindId),
    ).toBe(true);
    expect(readMind(conflictEnv.mindClient).textContent).toContain("User changed everything here.");

    // 3. Non-streamed call (Codex / OpenCode): zero draft events, lands identically (Case 12).
    const codexRun = scriptedRunner(async (agent, request) => {
      const frontId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: frontId, named: true } }),
      );
      request.progress?.({ kind: "tool", name: "propose_changes" });
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: frontId,
          version: read.version,
          changes: [{ paragraph: "¶end+", text: "Added without streaming." }],
        },
      });
      return { kind: "finished", reply: "Added a line." };
    });
    const codexEnv = await setupEnv(codexRun, { client: "codex" });
    await codexEnv.core.askInNote({ mindId: codexEnv.mindId, words: "add a line" });
    await codexEnv.ended(1);
    expect(codexEnv.drafts).toEqual([]);
    expect(readMind(codexEnv.mindClient).textContent).toContain("Added without streaming.");
  });

  // protects=a draft on screen stays when the User types in another paragraph, and lands there (#4392); fails_when=any edit to the Note clears the draft and refuses its call
  it("keeps a draft on screen while the User types in another paragraph, and lands it", async () => {
    const typed = gate();
    const drawn = gate();
    const run = scriptedRunner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      const changes = [{ paragraph: "¶2", text: "Second, rewritten." }];
      request.progress?.({
        kind: "draft",
        callId: "c-beside",
        mindId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Second, rewritten." }],
      });
      drawn.reached();
      await typed.shut;
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: read.version, changes },
      });
      return { kind: "finished", reply: "Rewrote the second paragraph." };
    });
    const env = await setupEnv(run);
    await env.core.askInNote({ mindId: env.mindId, words: "rewrite paragraph 2" });
    await drawn.at;
    const first = env.mindClient.blocks.get(0);
    const words = first instanceof Y.XmlElement ? first.get(0) : null;
    if (!(words instanceof Y.XmlText)) throw new Error("The first paragraph has no words.");
    words.insert(words.length, " Typed meanwhile.");
    await env.mindClient.settled();
    expect(await env.core.noteDrafts()).toHaveLength(1);
    typed.open();
    await env.ended(1);
    const landed = readMind(env.mindClient).textContent;
    expect(landed).toContain("Opening paragraph. Typed meanwhile.");
    expect(landed).toContain(", rewritten.");
    expect(env.drafts.some((each) => each.kind === "landing")).toBe(true);
  });

  // protects=real createOwnAi Claude Code input_json_delta stream decodes mid-word, escapes, UTF-16 surrogates, and a 100,000-character write incrementally as bounded deltas without re-emitting accumulated text (#4046); fails_when=escapes/surrogates break across chunks or deltas re-emit prior text
  it("streams escapes, surrogates, and 100,000 characters incrementally through createOwnAi (Cases 2, 16)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "own-ai-draft-100k-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const bin = join(dir, "bin");
    const conversations = join(dir, "conv");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(bin, { recursive: true });
    mkdirSync(conversations, { recursive: true });

    const payload100k = `Quote \\"hello\\"\\nLine 2 \\u00e9 \\uD83D\\uDE00 ${"abcdefghij ".repeat(9090)}`;
    const expectedText = JSON.parse(`"${payload100k}"`) as string;
    const jsonPayload = JSON.stringify({
      mindId: "mind-100k",
      version: "v1",
      changes: [{ paragraph: "¶0+", text: expectedText }],
    });

    const fakeClaude = join(bin, "claude");
    await writeFile(
      fakeClaude,
      `#!/usr/bin/env node
const rl = require("node:readline").createInterface({ input: process.stdin });
const say = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
const part = (event) => say({ type: "stream_event", event });
const raw = ${JSON.stringify(jsonPayload)};
let first = true;
rl.on("line", (line) => {
  const v = JSON.parse(line);
  if (v.type === "control_request") {
    say({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: { models: [], hooks_applied: true, hook_on_failure_supported: true } } });
    return;
  }
  if (v.type !== "user" || !first) return;
  first = false;
  say({ ...v, isReplay: true });
  say({ type: "system", subtype: "init", session_id: "sess-100k", tools: ["mcp__incarnamind__propose_changes"], mcp_servers: [{ name: "incarnamind", status: "connected" }], model: "claude-sonnet-4-6" });
  part({ type: "message_start", message: {} });
  part({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_100k", name: "mcp__incarnamind__propose_changes", input: {} } });
  // Cut first 80 chars into tiny 3-byte slices to split escapes and UTF-16 surrogates across chunks, then 256-byte chunks for the 100K body.
  for (let i = 0; i < Math.min(120, raw.length); i += 3) {
    part({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: raw.slice(i, i + 3) } });
  }
  for (let i = 120; i < raw.length; i += 256) {
    part({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: raw.slice(i, i + 256) } });
  }
  part({ type: "content_block_stop", index: 0 });
  say({ type: "result", subtype: "success", is_error: false, result: "Done." });
});
`,
    );
    await chmod(fakeClaude, 0o755);

    const ownAi = createOwnAi({
      conversations,
      command: fakeClaude,
    });
    let received = "";
    let draftSteps = 0;
    const toolInputs: Array<Record<string, unknown>> = [];
    const end = await ownAi.run({
      client: "claude-code",
      server: { command: "node", args: [], env: {} },
      tools: "all",
      instructions: "Test",
      prompt: "Write 100k",
      own: { ask: async () => "deny" },
      conversation: {
        key: "11111111-1111-4111-8111-111111111111",
        sessionId: "22222222-2222-4222-8222-222222222222",
        resume: false,
      },
      progress: (step) => {
        if (step.kind === "draft") {
          draftSteps += 1;
          for (const ch of step.changes) {
            if (ch.textDelta) received += ch.textDelta;
          }
        } else if (step.kind === "tool" && step.input) {
          toolInputs.push(step.input);
        }
      },
      signal: new AbortController().signal,
    });
    expect(end).toEqual({ kind: "finished", reply: "Done." });
    expect(received.startsWith('Quote "hello"\nLine 2 é 😀 ')).toBe(true);
    expect(received).toBe(expectedText);
    expect(received.length).toBeGreaterThan(100_000);
    expect(draftSteps).toBeGreaterThanOrEqual(2);
    // StreamedWriteParser emits summaryInput() ({ mindId }) instead of holding the 100k raw JSON payload.
    expect(toolInputs).toEqual([{ mindId: "mind-100k" }]);
  });

  // protects=propose_changes lists version before changes in its schema, holds rewrites, removals, and non-empty ¶end+ until a valid version arrives so shifted numbering anchors to the told blocks, and allows empty-note adds immediately (#4046, #4107); fails_when=changes precedes version in schema, a rewrite/removal draws against shifted current numbering before version arrives, non-empty ¶end+ draws without version, or empty-note adds are needlessly held
  it("puts version before changes in schema, holds rewrites, removals, and non-empty end adds until version arrives, and allows empty-note adds immediately", async () => {
    const waitingProposed = gate();
    const acceptedB = gate();
    const rewriteHeld = gate();
    const sendVersion = gate();
    const versionSent = gate();
    const endAddReady = gate();
    const emptyAddReady = gate();
    const finishAll = gate();
    let shiftedMindId = "";
    let emptyMindId = "";
    let schemaKeys: string[] = [];

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const listed = await agent.listTools();
      const proposeTool = listed.tools.find((t) => t.name === "propose_changes");
      const props = (proposeTool?.inputSchema as { properties?: Record<string, unknown> })
        ?.properties;
      schemaKeys = Object.keys(props ?? {});

      // Propose a waiting insert at ¶0+ on shiftedMindId so accepting it shifts ¶1 -> ¶2 while
      // keeping `waitPropose.version` valid (`then.settled === settled.version`).
      const readShifted = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: shiftedMindId, named: true },
        }),
      );
      const waitPropose = structured<{ version: string; status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: shiftedMindId,
            version: readShifted.version,
            changes: [{ paragraph: "¶0+", text: "Inserted B before A." }],
          },
        }),
      );
      expect(waitPropose.status).toBe("waiting");
      waitingProposed.reached();
      await acceptedB.shut;

      // Stream rewrite of ¶1 and removal of ¶2 WITHOUT version yet: must be held so B is NOT hidden!
      request.progress?.({
        kind: "draft",
        callId: "c-late-ver",
        mindId: shiftedMindId,
        changes: [
          { index: 0, paragraph: "¶1", textDelta: "Rewritten A." },
          { index: 1, paragraph: "¶2", remove: true },
        ],
      });
      rewriteHeld.reached();
      await sendVersion.shut;

      // Deliver the valid pre-accept version: ¶1 must anchor to A (not B!) and ¶2 to Second.
      request.progress?.({
        kind: "draft",
        callId: "c-late-ver",
        mindId: shiftedMindId,
        version: waitPropose.version,
        changes: [],
      });
      versionSent.reached();
      await endAddReady.shut;

      // End add (¶end+) on a non-empty Note without version must stay held (#4107).
      request.progress?.({
        kind: "draft",
        callId: "c-end-add",
        mindId: targetId,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Held non-empty end add." }],
      });
      // Empty Note adds (¶0+ and ¶end+) without version still draw immediately.
      request.progress?.({
        kind: "draft",
        callId: "c-empty-add",
        mindId: emptyMindId,
        changes: [{ index: 0, paragraph: "¶0+", textDelta: "Immediate empty-note add." }],
      });
      emptyAddReady.reached();
      await finishAll.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, harbourId, drafts, ended } = await setupEnv(run);
    const shiftedMind = await core.createMind({ title: "Shifted note", folderId: harbourId });
    shiftedMindId = shiftedMind.id;
    const shiftedClient = await connectToMind(core, shiftedMind.id);
    await writeMind(shiftedClient, [
      note("Opening paragraph."),
      note("Second paragraph."),
      note("Third paragraph."),
    ]);
    onTestFinished(() => shiftedClient.doc.destroy());
    const emptyMind = await core.createMind({ folderId: harbourId });
    emptyMindId = emptyMind.id;
    const blockAId = String(readMind(shiftedClient).child(0).attrs.id ?? "");
    const blockSecondId = String(readMind(shiftedClient).child(1).attrs.id ?? "");
    expect(blockAId).toBeTruthy();

    await core.askInNote({ mindId, words: "rewrite paragraph 1" });
    await waitingProposed.at;

    // Schema lists version before changes so models emit version first.
    expect(schemaKeys.indexOf("version")).toBeGreaterThanOrEqual(0);
    expect(schemaKeys.indexOf("changes")).toBeGreaterThan(schemaKeys.indexOf("version"));

    // Accept the waiting ¶0+ proposal so live ¶1 = B and live ¶2 = A, while waitPropose.version stays valid.
    shiftedClient.doc.transact(() => resolveProposals(shiftedClient.blocks, () => true, "accept"));
    const blockBId = String(readMind(shiftedClient).child(0).attrs.id ?? "");
    expect(blockBId).not.toBe(blockAId);
    acceptedB.open();

    await rewriteHeld.at;
    // Before version arrives, NOTHING may be drawn or anchored to B!
    expect(await core.noteDrafts()).toEqual([]);
    expect(drafts.filter((e) => e.kind === "delta" && e.mindId === shiftedMindId)).toEqual([]);
    sendVersion.open();

    await versionSent.at;
    // Once valid version arrives, ¶1 anchors to A (not B) and ¶2 anchors to original second paragraph.
    const snaps = await core.noteDrafts();
    expect(snaps).toHaveLength(1);
    expect(snaps[0]?.parts[0]?.anchor).toEqual({ kind: "replace", blockId: blockAId });
    expect(snaps[0]?.parts[0]?.text).toBe("Rewritten A.");
    expect(snaps[0]?.parts[1]?.anchor).toEqual({ kind: "replace", blockId: blockSecondId });
    expect(snaps[0]?.parts[1]?.remove).toBe(true);

    endAddReady.open();
    await emptyAddReady.at;
    const allSnaps = await core.noteDrafts();
    expect(allSnaps.some((s) => s.mindId === mindId)).toBe(false);
    expect(
      allSnaps.some(
        (s) =>
          s.mindId === emptyMindId && s.parts.some((p) => p.text === "Immediate empty-note add."),
      ),
    ).toBe(true);
    finishAll.open();
    await ended(1);
  });

  // protects=when the request carries a User selection, rewrites and removals are not drawn while streaming so a suffix change outside the selection never claims apply, while end adds and empty-note writes still draw using the single write predicate (#4046); fails_when=a selection-scoped rewrite or removal draws/hides before landing or end/empty adds stop drawing
  it("withholds rewrites and removals while streaming under a User selection, while still drawing end and empty-note adds", async () => {
    const suffixMid = gate();
    const suffixRelease = gate();
    const otherAndRemoveMid = gate();
    const otherAndRemoveRelease = gate();
    const addsMid = gate();
    const addsRelease = gate();
    let emptyMindId = "";
    let landedSuffixStatus = "";
    let landedEndAddStatus = "";

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );

      // 1. Middle of ¶1 selected; streamed rewrite alters the unselected suffix.
      //    Must not draw or hide ¶1 while writing; lands as "waiting".
      request.progress?.({
        kind: "draft",
        callId: "c-suffix",
        mindId: targetId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Keep before. Revised middle. WRONG" }],
      });
      suffixMid.reached();
      await suffixRelease.shut;
      const landedSuffix = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            version: read.version,
            changes: [{ paragraph: "¶1", text: "Keep before. Revised middle. WRONG" }],
          },
        }),
      );
      landedSuffixStatus = landedSuffix.status;

      // 2. Rewriting another paragraph (¶2) or removing a paragraph under a selection also does not draw.
      const readAfter = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );
      request.progress?.({
        kind: "draft",
        callId: "c-other-rewrite",
        mindId: targetId,
        version: readAfter.version,
        changes: [
          { index: 0, paragraph: "¶2", textDelta: "Outside selection replacement." },
          { index: 1, paragraph: "¶1", remove: true },
        ],
      });
      otherAndRemoveMid.reached();
      await otherAndRemoveRelease.shut;
      request.progress?.({ kind: "draftEnd", callId: "c-other-rewrite" });

      // 3. Adds at the end (¶end+) and writing into an empty Note still draw under a selection.
      request.progress?.({
        kind: "draft",
        callId: "c-end-add",
        mindId: targetId,
        version: readAfter.version,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Appended note line." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "c-empty-add",
        mindId: emptyMindId,
        changes: [{ index: 0, paragraph: "¶0+", textDelta: "Fresh empty-note text." }],
      });
      addsMid.reached();
      await addsRelease.shut;
      const landedEndAdd = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            version: readAfter.version,
            changes: [{ paragraph: "¶end+", text: "Appended note line." }],
          },
        }),
      );
      landedEndAddStatus = landedEndAdd.status;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, harbourId, mindClient, drafts, ended } = await setupEnv(run);
    const emptyMind = await core.createMind({ folderId: harbourId });
    emptyMindId = emptyMind.id;
    writeMind(mindClient, [
      note("Keep before. Old middle. Keep after."),
      note("Second paragraph."),
    ]);
    const block1Id = String(readMind(mindClient).child(0).attrs.id ?? "");
    expect(block1Id).toBeTruthy();

    await core.askInNote({
      mindId,
      words: "edit the selected words",
      selection: [{ blockId: block1Id, before: "Keep before. ", after: " Keep after." }],
    });

    await suffixMid.at;
    // Nothing drawn, hidden, or replaced before the write!
    expect(await core.noteDrafts()).toEqual([]);
    expect(drafts.filter((e) => e.kind === "delta")).toEqual([]);
    suffixRelease.open();

    await otherAndRemoveMid.at;
    expect(landedSuffixStatus).toBe("waiting");
    expect(await core.noteDrafts()).toEqual([]);
    expect(drafts.filter((e) => e.kind === "delta")).toEqual([]);
    otherAndRemoveRelease.open();

    await addsMid.at;
    const addSnaps = await core.noteDrafts();
    expect(addSnaps).toHaveLength(2);
    const endSnap = addSnaps.find((s) => s.mindId === mindId);
    expect(endSnap?.mode).toBe("waiting");
    expect(endSnap?.parts[0]).toMatchObject({
      anchor: { kind: "end" },
      text: "Appended note line.",
    });
    const emptySnap = addSnaps.find((s) => s.mindId === emptyMindId);
    expect(emptySnap?.parts[0]?.text).toBe("Fresh empty-note text.");
    addsRelease.open();

    await ended(1);
    expect(landedEndAddStatus).toBe("waiting");
  });

  // protects=with a call ID, landing or failing resolves only that call's draft while leaving sibling drafts active and dropping later deltas for the resolved call (#4046); fails_when=a call-ID landing/failure clears a sibling draft or lets a resolved call reappear on later deltas
  it("resolves drafts by call ID when provided, leaving sibling drafts active and dropping later deltas for the resolved call", async () => {
    const bothActive = gate();
    const proceedLandA = gate();
    const afterLandA = gate();
    const proceedLateA = gate();
    const afterLateA = gate();
    const proceedFailC = gate();
    const afterFailC = gate();
    const proceedLandB = gate();
    const afterLandB = gate();
    const finishRun = gate();

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );

      request.progress?.({
        kind: "draft",
        callId: "call-a",
        mindId: targetId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Updated opening from A." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "call-b",
        mindId: targetId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Part one from B" }],
      });
      bothActive.reached();
      await proceedLandA.shut;

      // Land call-a WITH its call ID while call-b is active: only call-a swaps.
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: read.version,
          changes: [{ paragraph: "¶1", text: "Updated opening from A." }],
        },
        _meta: { "claudecode/toolUseId": "call-a" },
      });
      afterLandA.reached();
      await proceedLateA.shut;

      // Late deltas for already-landed call-a must be dropped; call-b continues normally.
      request.progress?.({
        kind: "draft",
        callId: "call-a",
        mindId: targetId,
        version: read.version,
        changes: [
          { index: 0, paragraph: "¶1", textDelta: "Late ghost delta for A." },
          { index: 1, paragraph: "¶end+", textDelta: "Another ghost paragraph." },
        ],
      });
      request.progress?.({
        kind: "draft",
        callId: "call-b",
        mindId: targetId,
        changes: [{ index: 0, textDelta: " and part two." }],
      });
      afterLateA.reached();
      await proceedFailC.shut;

      // Fail call-c WITH its call ID while call-b is still active: only call-c clears.
      const readBeforeC = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );
      request.progress?.({
        kind: "draft",
        callId: "call-c",
        mindId: targetId,
        version: readBeforeC.version,
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Will fail." }],
      });
      const failed = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: "stale-version",
          changes: [{ paragraph: "¶3", text: "Will fail." }],
        },
        _meta: { "claudecode/toolUseId": "call-c" },
      })) as { isError?: boolean };
      expect(failed.isError).toBe(true);
      request.progress?.({
        kind: "draft",
        callId: "call-c",
        mindId: targetId,
        version: readBeforeC.version,
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Late delta after failure." }],
      });
      afterFailC.reached();
      await proceedLandB.shut;

      // Now only call-b remains active: landing without a call ID swaps call-b cleanly.
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: readBeforeC.version,
          changes: [{ paragraph: "¶2", text: "Part one from B and part two." }],
        },
      });
      afterLandB.reached();

      await finishRun.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, drafts, ended } = await setupEnv(run);
    await core.askInNote({ mindId, words: "run parallel calls with call IDs" });

    await bothActive.at;
    expect(await core.noteDrafts()).toHaveLength(2);
    proceedLandA.open();

    await afterLandA.at;
    const landA = drafts.filter((e) => e.kind === "landing");
    expect(landA).toHaveLength(1);
    expect(landA[0]?.draftId.endsWith(":call-a")).toBe(true);
    expect(drafts.filter((e) => e.kind === "clear")).toEqual([]);
    const afterASnaps = await core.noteDrafts();
    expect(afterASnaps).toHaveLength(1);
    expect(afterASnaps[0]?.draftId.endsWith(":call-b")).toBe(true);
    const deltasBeforeLateA = drafts.filter(
      (e) => e.kind === "delta" && e.draftId.endsWith(":call-a"),
    ).length;
    proceedLateA.open();

    await afterLateA.at;
    expect(drafts.filter((e) => e.kind === "delta" && e.draftId.endsWith(":call-a")).length).toBe(
      deltasBeforeLateA,
    );
    const afterBSnaps = await core.noteDrafts();
    expect(afterBSnaps).toHaveLength(1);
    expect(afterBSnaps[0]?.draftId.endsWith(":call-b")).toBe(true);
    expect(afterBSnaps[0]?.parts[0]?.text).toBe("Part one from B and part two.");
    proceedFailC.open();

    await afterFailC.at;
    const clearsAfterC = drafts.filter((e) => e.kind === "clear");
    expect(clearsAfterC).toHaveLength(1);
    expect(clearsAfterC[0]?.draftId.endsWith(":call-c")).toBe(true);
    expect(drafts.filter((e) => e.kind === "delta" && e.draftId.endsWith(":call-c"))).toHaveLength(
      1,
    );
    const snapsAfterC = await core.noteDrafts();
    expect(snapsAfterC).toHaveLength(1);
    expect(snapsAfterC[0]?.draftId.endsWith(":call-b")).toBe(true);
    proceedLandB.open();

    await afterLandB.at;
    const landAll = drafts.filter((e) => e.kind === "landing");
    expect(landAll).toHaveLength(2);
    expect(landAll[1]?.draftId.endsWith(":call-b")).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);

    finishRun.open();
    await ended(1);
  });

  // protects=without a call ID, matching counts active drafts for the conversation and Note: 0 is a no-op, 1 swaps on landing or clears on failure (including a partial multi-paragraph draft), and 2 or 3 clear all drafts with no swap (including exact text beside its unfinished prefix) (#4046); fails_when=content/paragraph/version heuristics exclude a single partial draft or pick one of multiple active drafts
  it("without a call ID, swaps one active draft and clears two or three with no swap on landing and failure", async () => {
    const stepGates = Array.from({ length: 7 }, () => gate());
    const finishRun = gate();

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const readVersion = async () =>
        structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
        ).version;

      // 0 active drafts: landing and failure emit no draft events.
      const v0 = await readVersion();
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: v0,
          changes: [{ paragraph: "¶1", text: "Zero-draft landing." }],
        },
      });
      const zeroFail = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: "stale-0",
          changes: [{ paragraph: "¶1", text: "Zero-draft failure." }],
        },
      })) as { isError?: boolean };
      expect(zeroFail.isError).toBe(true);
      stepGates[0]?.reached();
      await stepGates[0]?.shut;

      // 1 active draft (partial multi-paragraph draft): landing swaps it.
      const v1 = await readVersion();
      request.progress?.({
        kind: "draft",
        callId: "one-land",
        mindId: targetId,
        version: v1,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Partial first" }],
      });
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: v1,
          changes: [
            { paragraph: "¶1", text: "Partial first finished." },
            { paragraph: "¶2", text: "Second paragraph that never streamed yet." },
          ],
        },
      });
      stepGates[1]?.reached();
      await stepGates[1]?.shut;

      // 1 active draft (partial multi-paragraph draft): failure clears it.
      const v1Fail = await readVersion();
      request.progress?.({
        kind: "draft",
        callId: "one-fail",
        mindId: targetId,
        version: v1Fail,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Partial failing first" }],
      });
      const oneFail = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: "stale-1",
          changes: [
            { paragraph: "¶1", text: "Partial failing first finished." },
            { paragraph: "¶2", text: "Second failing paragraph." },
          ],
        },
      })) as { isError?: boolean };
      expect(oneFail.isError).toBe(true);
      stepGates[2]?.reached();
      await stepGates[2]?.shut;

      // 2 active drafts (exact text beside its unfinished prefix): landing clears both, no swap.
      const v2 = await readVersion();
      request.progress?.({
        kind: "draft",
        callId: "two-land-exact",
        mindId: targetId,
        version: v2,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Exact revised opening." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "two-land-prefix",
        mindId: targetId,
        version: v2,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Exact" }],
      });
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: v2,
          changes: [{ paragraph: "¶1", text: "Exact revised opening." }],
        },
      });
      stepGates[3]?.reached();
      await stepGates[3]?.shut;

      // 2 active drafts (exact text beside its unfinished prefix): failure clears both.
      const v2Fail = await readVersion();
      request.progress?.({
        kind: "draft",
        callId: "two-fail-exact",
        mindId: targetId,
        version: v2Fail,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Exact failing line." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "two-fail-prefix",
        mindId: targetId,
        version: v2Fail,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Exact" }],
      });
      const twoFail = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: "stale-2",
          changes: [{ paragraph: "¶2", text: "Exact failing line." }],
        },
      })) as { isError?: boolean };
      expect(twoFail.isError).toBe(true);
      stepGates[4]?.reached();
      await stepGates[4]?.shut;

      // 3 active drafts on different paragraphs: landing clears all three, no swap.
      const v3 = await readVersion();
      request.progress?.({
        kind: "draft",
        callId: "tri-land-1",
        mindId: targetId,
        version: v3,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Tri land one." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "tri-land-2",
        mindId: targetId,
        version: v3,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Tri land two." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "tri-land-3",
        mindId: targetId,
        version: v3,
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Tri land three." }],
      });
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: v3,
          changes: [{ paragraph: "¶1", text: "Tri land one." }],
        },
      });
      stepGates[5]?.reached();
      await stepGates[5]?.shut;

      // 3 active drafts: failure clears all three.
      const v3Fail = await readVersion();
      request.progress?.({
        kind: "draft",
        callId: "tri-fail-1",
        mindId: targetId,
        version: v3Fail,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Tri fail one." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "tri-fail-2",
        mindId: targetId,
        version: v3Fail,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Tri fail two." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "tri-fail-3",
        mindId: targetId,
        version: v3Fail,
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Tri fail three." }],
      });
      const triFail = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: "stale-3",
          changes: [{ paragraph: "¶1", text: "Tri fail one." }],
        },
      })) as { isError?: boolean };
      expect(triFail.isError).toBe(true);
      stepGates[6]?.reached();
      await stepGates[6]?.shut;

      await finishRun.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, drafts, ended } = await setupEnv(run);
    await core.askInNote({ mindId, words: "exercise zero one two three drafts" });

    // After 0 active drafts (land + fail): no draft events at all.
    await stepGates[0]?.at;
    expect(drafts).toEqual([]);
    expect(await core.noteDrafts()).toEqual([]);
    stepGates[0]?.open();

    // After 1 active partial multi-paragraph draft landing: swapped via landing.
    await stepGates[1]?.at;
    expect(drafts.filter((e) => e.kind === "landing").map((e) => e.draftId)).toEqual([
      expect.stringMatching(/:one-land$/),
    ]);
    expect(drafts.filter((e) => e.kind === "clear")).toEqual([]);
    expect(await core.noteDrafts()).toEqual([]);
    let cursor = drafts.length;
    stepGates[1]?.open();

    // After 1 active partial multi-paragraph draft failure: cleared.
    await stepGates[2]?.at;
    expect(
      drafts
        .slice(cursor)
        .filter((e) => e.kind === "clear")
        .map((e) => e.draftId),
    ).toEqual([expect.stringMatching(/:one-fail$/)]);
    expect(drafts.slice(cursor).filter((e) => e.kind === "landing")).toEqual([]);
    expect(await core.noteDrafts()).toEqual([]);
    cursor = drafts.length;
    stepGates[2]?.open();

    // After 2 active drafts (exact beside prefix) landing: zero landing, both cleared.
    await stepGates[3]?.at;
    expect(drafts.slice(cursor).filter((e) => e.kind === "landing")).toEqual([]);
    const clearedTwoLand = drafts
      .slice(cursor)
      .filter((e) => e.kind === "clear")
      .map((e) => e.draftId);
    expect(clearedTwoLand).toHaveLength(2);
    expect(clearedTwoLand.some((id) => id.endsWith(":two-land-exact"))).toBe(true);
    expect(clearedTwoLand.some((id) => id.endsWith(":two-land-prefix"))).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);
    cursor = drafts.length;
    stepGates[3]?.open();

    // After 2 active drafts (exact beside prefix) failure: both cleared.
    await stepGates[4]?.at;
    expect(drafts.slice(cursor).filter((e) => e.kind === "landing")).toEqual([]);
    const clearedTwoFail = drafts
      .slice(cursor)
      .filter((e) => e.kind === "clear")
      .map((e) => e.draftId);
    expect(clearedTwoFail).toHaveLength(2);
    expect(clearedTwoFail.some((id) => id.endsWith(":two-fail-exact"))).toBe(true);
    expect(clearedTwoFail.some((id) => id.endsWith(":two-fail-prefix"))).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);
    cursor = drafts.length;
    stepGates[4]?.open();

    // After 3 active drafts landing: zero landing, all three cleared.
    await stepGates[5]?.at;
    expect(drafts.slice(cursor).filter((e) => e.kind === "landing")).toEqual([]);
    const clearedTriLand = drafts
      .slice(cursor)
      .filter((e) => e.kind === "clear")
      .map((e) => e.draftId);
    expect(clearedTriLand).toHaveLength(3);
    expect(clearedTriLand.some((id) => id.endsWith(":tri-land-1"))).toBe(true);
    expect(clearedTriLand.some((id) => id.endsWith(":tri-land-2"))).toBe(true);
    expect(clearedTriLand.some((id) => id.endsWith(":tri-land-3"))).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);
    cursor = drafts.length;
    stepGates[5]?.open();

    // After 3 active drafts failure: all three cleared.
    await stepGates[6]?.at;
    expect(drafts.slice(cursor).filter((e) => e.kind === "landing")).toEqual([]);
    const clearedTriFail = drafts
      .slice(cursor)
      .filter((e) => e.kind === "clear")
      .map((e) => e.draftId);
    expect(clearedTriFail).toHaveLength(3);
    expect(clearedTriFail.some((id) => id.endsWith(":tri-fail-1"))).toBe(true);
    expect(clearedTriFail.some((id) => id.endsWith(":tri-fail-2"))).toBe(true);
    expect(clearedTriFail.some((id) => id.endsWith(":tri-fail-3"))).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);
    stepGates[6]?.open();

    finishRun.open();
    await ended(1);
  });

  // protects=call-ID-less draft counting is strictly scoped per (conversation, Note): landing or failing on Note A never clears Note B's draft, and one conversation landing or failing on a shared Note never affects another conversation's draft on that Note (#4046); fails_when=drafts from another Note or another conversation are counted together or cleared across boundaries
  it("scopes call-ID-less matching to one conversation and one Note across two conversations and two Notes", async () => {
    let note1Id = "";
    let note2Id = "";
    const conv2Active = gate();
    const conv1Steps = Array.from({ length: 4 }, () => gate());
    const conv2Proceed = gate();
    const conv2Done = gate();

    const run = scriptedRunner(async (agent, request) => {
      const frontId = mindIdOf(request);
      if (frontId === note2Id) {
        // Conversation 2 starts on Note 2 and streams a draft into shared Note 1.
        const r1 = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: note1Id, named: true } }),
        );
        request.progress?.({
          kind: "draft",
          callId: "shared-call",
          mindId: note1Id,
          version: r1.version,
          changes: [{ index: 0, paragraph: "¶end+", textDelta: "Conv2 draft on Note 1" }],
        });
        conv2Active.reached();
        await conv2Proceed.shut;

        // Conv2's draft on Note 1 must still accept deltas and swap cleanly when Conv2 lands.
        request.progress?.({
          kind: "draft",
          callId: "shared-call",
          mindId: note1Id,
          changes: [{ index: 0, textDelta: " still alive." }],
        });
        const r1Now = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: note1Id, named: true } }),
        );
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: note1Id,
            version: r1Now.version,
            changes: [{ paragraph: "¶end+", text: "Conv2 draft on Note 1 still alive." }],
          },
        });
        conv2Done.reached();
        return { kind: "finished", reply: "Conv2 done." };
      }

      // Conversation 1 runs on Note 1 while Conv2 already holds an active draft on Note 1.
      const readVer = async (id: string) =>
        structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: id, named: true } }),
        ).version;

      const v1 = await readVer(note1Id);
      const v2 = await readVer(note2Id);

      // Conv1 streams 1 draft on Note 1 (same callId as Conv2!) and 1 draft on Note 2.
      request.progress?.({
        kind: "draft",
        callId: "shared-call",
        mindId: note1Id,
        version: v1,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Conv1 single on Note 1." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "conv1-note2",
        mindId: note2Id,
        version: v2,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Conv1 draft on Note 2" }],
      });

      // Landing on Note 1 without call ID sees count=1 for (Conv1, Note 1) -> swaps ONLY Conv1's Note 1 draft.
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: note1Id,
          version: v1,
          changes: [{ paragraph: "¶1", text: "Conv1 single on Note 1." }],
        },
      });
      conv1Steps[0]?.reached();
      await conv1Steps[0]?.shut;

      // Conv1's Note 2 draft keeps streaming; Conv1 now starts 2 drafts on Note 1 and lands Note 1.
      request.progress?.({
        kind: "draft",
        callId: "conv1-note2",
        mindId: note2Id,
        changes: [{ index: 0, textDelta: " updated." }],
      });
      const v1Next = await readVer(note1Id);
      request.progress?.({
        kind: "draft",
        callId: "c1-pair-a",
        mindId: note1Id,
        version: v1Next,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Pair A." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "c1-pair-b",
        mindId: note1Id,
        version: v1Next,
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Pair B." }],
      });
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: note1Id,
          version: v1Next,
          changes: [{ paragraph: "¶2", text: "Pair A." }],
        },
      });
      conv1Steps[1]?.reached();
      await conv1Steps[1]?.shut;

      // Conv1 starts 2 drafts on Note 1 and fails Note 1 -> clears only Conv1's Note 1 drafts.
      const v1Fail = await readVer(note1Id);
      request.progress?.({
        kind: "draft",
        callId: "c1-fail-a",
        mindId: note1Id,
        version: v1Fail,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Fail A." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "c1-fail-b",
        mindId: note1Id,
        version: v1Fail,
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Fail B." }],
      });
      const refused = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: note1Id,
          version: "stale-x",
          changes: [{ paragraph: "¶2", text: "Fail A." }],
        },
      })) as { isError?: boolean };
      expect(refused.isError).toBe(true);
      conv1Steps[2]?.reached();
      await conv1Steps[2]?.shut;

      // Conv1 lands its untouched Note 2 draft -> count=1 for (Conv1, Note 2) -> swaps it.
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: note2Id,
          version: v2,
          changes: [{ paragraph: "¶1", text: "Conv1 draft on Note 2 updated." }],
        },
      });
      conv1Steps[3]?.reached();
      await conv1Steps[3]?.shut;

      return { kind: "finished", reply: "Conv1 done." };
    });

    const { core, mindId, harbourId, drafts, ended } = await setupEnv(run);
    note1Id = mindId;
    const note2 = await core.createMind({ title: "Second note", folderId: harbourId });
    note2Id = note2.id;
    const note2Client = await connectToMind(core, note2.id);
    await writeMind(note2Client, [note("Note two opening.")]);
    onTestFinished(() => note2Client.doc.destroy());

    const start2 = await core.askInNote({ mindId: note2Id, words: "conv2 edits note 1" });
    const conv2Id = convOf(start2);
    await conv2Active.at;

    const start1 = await core.askInNote({ mindId: note1Id, words: "conv1 edits both notes" });
    const conv1Id = convOf(start1);
    expect(conv1Id).not.toBe(conv2Id);

    // Step 0: Conv1 landed its 1 draft on Note 1; Conv1's Note 2 draft and Conv2's Note 1 draft remain.
    await conv1Steps[0]?.at;
    expect(drafts.filter((e) => e.kind === "landing").map((e) => e.draftId)).toEqual([
      `${conv1Id}:shared-call`,
    ]);
    expect(drafts.filter((e) => e.kind === "clear")).toEqual([]);
    const afterStep0 = (await core.noteDrafts()).map((s) => s.draftId).sort();
    expect(afterStep0).toEqual([`${conv1Id}:conv1-note2`, `${conv2Id}:shared-call`].sort());
    let cursor = drafts.length;
    conv1Steps[0]?.open();

    // Step 1: Conv1 landed with 2 drafts on Note 1 -> cleared only c1-pair-a/b, zero landing.
    await conv1Steps[1]?.at;
    expect(drafts.slice(cursor).filter((e) => e.kind === "landing")).toEqual([]);
    expect(
      drafts
        .slice(cursor)
        .filter((e) => e.kind === "clear")
        .map((e) => e.draftId)
        .sort(),
    ).toEqual([`${conv1Id}:c1-pair-a`, `${conv1Id}:c1-pair-b`].sort());
    const afterStep1 = await core.noteDrafts();
    expect(afterStep1.map((s) => s.draftId).sort()).toEqual(
      [`${conv1Id}:conv1-note2`, `${conv2Id}:shared-call`].sort(),
    );
    expect(afterStep1.find((s) => s.draftId === `${conv1Id}:conv1-note2`)?.parts[0]?.text).toBe(
      "Conv1 draft on Note 2 updated.",
    );
    cursor = drafts.length;
    conv1Steps[1]?.open();

    // Step 2: Conv1 failed with 2 drafts on Note 1 -> cleared only c1-fail-a/b.
    await conv1Steps[2]?.at;
    expect(
      drafts
        .slice(cursor)
        .filter((e) => e.kind === "clear")
        .map((e) => e.draftId)
        .sort(),
    ).toEqual([`${conv1Id}:c1-fail-a`, `${conv1Id}:c1-fail-b`].sort());
    expect((await core.noteDrafts()).map((s) => s.draftId).sort()).toEqual(
      [`${conv1Id}:conv1-note2`, `${conv2Id}:shared-call`].sort(),
    );
    cursor = drafts.length;
    conv1Steps[2]?.open();

    // Step 3: Conv1 landed its untouched Note 2 draft -> swapped; Conv2's Note 1 draft still alive!
    await conv1Steps[3]?.at;
    expect(
      drafts
        .slice(cursor)
        .filter((e) => e.kind === "landing")
        .map((e) => e.draftId),
    ).toEqual([`${conv1Id}:conv1-note2`]);
    expect((await core.noteDrafts()).map((s) => s.draftId)).toEqual([`${conv2Id}:shared-call`]);
    cursor = drafts.length;
    conv1Steps[3]?.open();

    // Conv2 appends a delta and lands on Note 1 -> swaps cleanly.
    conv2Proceed.open();
    await conv2Done.at;
    expect(
      drafts
        .slice(cursor)
        .filter((e) => e.kind === "landing")
        .map((e) => e.draftId),
    ).toEqual([`${conv2Id}:shared-call`]);
    expect(await core.noteDrafts()).toEqual([]);

    await ended(2);
  });

  // protects=a draft cleared by landing or failure never returns for that call: subsequent deltas (text continuations, new paragraphs, or late versions) for the cleared call are dropped and leave active draft count at zero (#4046); fails_when=a late delta recreates a cleared draft or re-adds a hidden entry to active drafts
  it("never resurrects a cleared draft when later deltas arrive for that call", async () => {
    const afterMultiLand = gate();
    const afterMultiFail = gate();
    const afterSingleLand = gate();
    const afterFreshLand = gate();
    const finishRun = gate();

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const readVer = async () =>
        structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
        ).version;

      // 1. Two drafts cleared on call-ID-less landing -> later deltas for both are dropped.
      const v1 = await readVer();
      request.progress?.({
        kind: "draft",
        callId: "dead-land-a",
        mindId: targetId,
        version: v1,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "First" }],
      });
      request.progress?.({
        kind: "draft",
        callId: "dead-land-b",
        mindId: targetId,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Held without version" }],
      });
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: v1,
          changes: [{ paragraph: "¶1", text: "First completed." }],
        },
      });
      // Send continuation, new paragraph, and late version for both cleared calls.
      request.progress?.({
        kind: "draft",
        callId: "dead-land-a",
        mindId: targetId,
        version: v1,
        changes: [
          { index: 0, paragraph: "¶1", textDelta: " more after clear" },
          { index: 1, paragraph: "¶end+", textDelta: "Ghost paragraph" },
        ],
      });
      request.progress?.({
        kind: "draft",
        callId: "dead-land-b",
        mindId: targetId,
        version: v1,
        changes: [{ index: 0, paragraph: "¶2", textDelta: " late version arrives" }],
      });
      afterMultiLand.reached();
      await afterMultiLand.shut;

      // 2. Two drafts cleared on call-ID-less failure -> later deltas for both are dropped.
      const vFail = await readVer();
      request.progress?.({
        kind: "draft",
        callId: "dead-fail-a",
        mindId: targetId,
        version: vFail,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Fail A" }],
      });
      request.progress?.({
        kind: "draft",
        callId: "dead-fail-b",
        mindId: targetId,
        version: vFail,
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Fail B" }],
      });
      const refused = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: "stale-f",
          changes: [{ paragraph: "¶2", text: "Fail A" }],
        },
      })) as { isError?: boolean };
      expect(refused.isError).toBe(true);
      request.progress?.({
        kind: "draft",
        callId: "dead-fail-a",
        mindId: targetId,
        version: vFail,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Zombie after fail A" }],
      });
      request.progress?.({
        kind: "draft",
        callId: "dead-fail-b",
        mindId: targetId,
        version: vFail,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Zombie after fail B" }],
      });
      afterMultiFail.reached();
      await afterMultiFail.shut;

      // 3. Single draft swapped on landing -> later deltas for it are dropped.
      const v2 = await readVer();
      request.progress?.({
        kind: "draft",
        callId: "dead-single",
        mindId: targetId,
        version: v2,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Single draft" }],
      });
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: v2,
          changes: [{ paragraph: "¶2", text: "Single draft." }],
        },
      });
      request.progress?.({
        kind: "draft",
        callId: "dead-single",
        mindId: targetId,
        version: v2,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Zombie after single land" }],
      });
      afterSingleLand.reached();
      await afterSingleLand.shut;

      // 4. A fresh call starts and lands without call ID -> count is 1 (no zombies in active) -> swaps!
      const v3 = await readVer();
      request.progress?.({
        kind: "draft",
        callId: "fresh-call",
        mindId: targetId,
        version: v3,
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Fresh call succeeds." }],
      });
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: v3,
          changes: [{ paragraph: "¶3", text: "Fresh call succeeds." }],
        },
      });
      afterFreshLand.reached();

      await finishRun.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, drafts, ended } = await setupEnv(run);
    await core.askInNote({ mindId, words: "drop late deltas after clear" });

    await afterMultiLand.at;
    expect(await core.noteDrafts()).toEqual([]);
    expect(drafts.filter((e) => e.kind === "landing")).toEqual([]);
    // dead-land-a emitted 1 delta before landing, 1 clear on landing, and 0 deltas after;
    // dead-land-b was held without version (never emitted) and stayed unemitted after late version.
    expect(
      drafts.filter((e) => e.kind === "delta" && e.draftId.endsWith(":dead-land-a")),
    ).toHaveLength(1);
    expect(drafts.filter((e) => e.draftId.endsWith(":dead-land-b"))).toEqual([]);
    expect(drafts.filter((e) => e.kind === "clear").map((e) => e.draftId)).toEqual([
      expect.stringMatching(/:dead-land-a$/),
    ]);
    let cursor = drafts.length;
    afterMultiLand.open();

    await afterMultiFail.at;
    expect(await core.noteDrafts()).toEqual([]);
    expect(
      drafts.slice(cursor).filter((e) => e.kind === "delta" && e.draftId.endsWith(":dead-fail-a")),
    ).toHaveLength(1);
    expect(
      drafts.slice(cursor).filter((e) => e.kind === "delta" && e.draftId.endsWith(":dead-fail-b")),
    ).toHaveLength(1);
    expect(drafts.slice(cursor).filter((e) => e.kind === "clear")).toHaveLength(2);
    cursor = drafts.length;
    afterMultiFail.open();

    await afterSingleLand.at;
    expect(await core.noteDrafts()).toEqual([]);
    expect(
      drafts.slice(cursor).filter((e) => e.kind === "delta" && e.draftId.endsWith(":dead-single")),
    ).toHaveLength(1);
    expect(
      drafts
        .slice(cursor)
        .filter((e) => e.kind === "landing")
        .map((e) => e.draftId),
    ).toEqual([expect.stringMatching(/:dead-single$/)]);
    cursor = drafts.length;
    afterSingleLand.open();

    await afterFreshLand.at;
    expect(await core.noteDrafts()).toEqual([]);
    expect(
      drafts
        .slice(cursor)
        .filter((e) => e.kind === "landing")
        .map((e) => e.draftId),
    ).toEqual([expect.stringMatching(/:fresh-call$/)]);

    finishRun.open();
    await ended(1);
  });

  // protects=ending a run by finishing, Stop, failure result, or thrown error clears every remaining draft of that conversation whatever matched (#4046); fails_when=an unmatched or abandoned draft survives the end of a run
  it("clears every remaining draft of a conversation when the run finishes, stops, or errors", async () => {
    for (const outcome of ["finished", "stop", "failed", "thrown"] as const) {
      const streamed = gate();
      const release = gate();
      const run = scriptedRunner(async (agent, request) => {
        const targetId = mindIdOf(request);
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
        );
        request.progress?.({
          kind: "draft",
          callId: `unmatched-1-${outcome}`,
          mindId: targetId,
          version: read.version,
          changes: [{ index: 0, paragraph: "¶end+", textDelta: "Unlanded draft one." }],
        });
        request.progress?.({
          kind: "draft",
          callId: `unmatched-2-${outcome}`,
          mindId: targetId,
          version: read.version,
          changes: [{ index: 0, paragraph: "¶end+", textDelta: "Unlanded draft two." }],
        });
        streamed.reached();
        if (outcome === "stop") {
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "finished", reply: "" };
        }
        await release.shut;
        if (outcome === "failed") return { kind: "failed", reason: "other" };
        if (outcome === "thrown") throw new Error("runner crashed");
        return { kind: "finished", reply: "Finished without calling propose_changes." };
      });

      const { core, mindId, drafts, ended } = await setupEnv(run);
      const start = await core.askInNote({ mindId, words: `end by ${outcome}` });
      await streamed.at;
      expect(await core.noteDrafts()).toHaveLength(2);

      if (outcome === "stop") {
        await core.stopInNote(convOf(start));
      } else {
        release.open();
      }
      await ended(1);

      expect(await core.noteDrafts()).toEqual([]);
      const cleared = drafts.filter((e) => e.kind === "clear").map((e) => e.draftId);
      expect(cleared).toHaveLength(2);
      expect(cleared.some((id) => id.endsWith(`:unmatched-1-${outcome}`))).toBe(true);
      expect(cleared.some((id) => id.endsWith(`:unmatched-2-${outcome}`))).toBe(true);
    }
  });

  // protects=a real propose_changes write keeps both complete [cite:…] tags and newline-terminated [cite:abc literal inside fenced code blocks (pinning equivalence with the streamed draft, #4046); fails_when=the write strips, alters, or converts citation-like text inside a fenced code block
  it("keeps complete and newline-broken [cite: text literal inside fenced code blocks when written by propose_changes", async () => {
    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );
      structured(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            version: read.version,
            changes: [
              { paragraph: "¶end+", text: "```\nconst tag = '[cite:abc123]';\n```" },
              { paragraph: "¶+", text: "```\n[cite:abc\ncontinuation\n```" },
              { paragraph: "¶+", text: "```\n[cite:abc\ncontinuation]\n```" },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Added code blocks." };
    });

    const { core, mindId, mindClient, ended } = await setupEnv(run);
    await core.askInNote({ mindId, words: "add code examples with cite text" });
    await ended(1);
    const codeBlocks: string[] = [];
    readMind(mindClient).forEach((node) => {
      if (node.type.name === "codeBlock") codeBlocks.push(node.textContent);
    });
    expect(codeBlocks).toEqual([
      "const tag = '[cite:abc123]';",
      "[cite:abc\ncontinuation",
      "[cite:abc\ncontinuation]",
    ]);
  });

  // protects=a versionless ¶0+ propose_changes into an untitled or titled empty Note streams live and lands without read_mind, while a Note holding a non-prose Block (codeBlock) does not stream as emptyNote (#4033, #4046, #4161); fails_when=versionless empty-Note stream stalls waiting for version or a non-empty Note streams as empty
  it("streams versionless ¶0+ into untitled and titled empty Notes and does not treat a code-block-only Note as empty", async () => {
    const emptyMid = gate();
    const emptyRelease = gate();
    const titledMid = gate();
    const titledRelease = gate();
    const storedMid = gate();
    const storedRelease = gate();
    const codeMid = gate();
    const codeRelease = gate();
    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      if (
        request.prompt.includes("write empty draft") ||
        request.prompt.includes("heading only") ||
        request.prompt.includes("stored title")
      ) {
        const isTitled = request.prompt.includes("heading only");
        const isStored = request.prompt.includes("stored title");
        const callId = isTitled ? "c-titled" : isStored ? "c-stored" : "c-empty";
        const mid = isTitled ? titledMid : isStored ? storedMid : emptyMid;
        const release = isTitled ? titledRelease : isStored ? storedRelease : emptyRelease;
        request.progress?.({ kind: "tool", name: "propose_changes" });
        request.progress?.({
          kind: "draft",
          callId,
          mindId: targetId,
          changes: [{ index: 0, paragraph: "¶0+", textDelta: "Direct streamed opening." }],
        });
        mid.reached();
        await release.shut;
        const res = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetId,
              changes: [{ paragraph: "¶0+", text: "Direct streamed opening." }],
            },
          }),
        );
        expect(res.status).toBe("applied");
        return { kind: "finished", reply: "Wrote opening." };
      }
      request.progress?.({ kind: "tool", name: "propose_changes" });
      request.progress?.({
        kind: "draft",
        callId: "c-code-nonempty",
        mindId: targetId,
        changes: [{ index: 0, paragraph: "¶0+", textDelta: "Should stay held without version." }],
      });
      codeMid.reached();
      await codeRelease.shut;
      const denied = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          changes: [{ paragraph: "¶0+", text: "Should stay held without version." }],
        },
      })) as { isError?: boolean };
      expect(denied.isError).toBe(true);
      return { kind: "finished", reply: "Refused as non-empty." };
    });

    const { core, harbourId, drafts, ended } = await setupEnv(run);

    const empty = await core.createMind({ folderId: harbourId });
    const emptyClient = await connectToMind(core, empty.id);
    await writeMind(emptyClient, [note("")]);
    onTestFinished(() => emptyClient.doc.destroy());

    await core.askInNote({ mindId: empty.id, words: "write empty draft" });
    await emptyMid.at;
    const emptySnaps = await core.noteDrafts();
    expect(emptySnaps).toHaveLength(1);
    expect(emptySnaps[0]).toMatchObject({
      mindId: empty.id,
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "top" }, text: "Direct streamed opening." }],
    });
    emptyRelease.open();
    await ended(1);
    expect(drafts.some((e) => e.kind === "landing" && e.mindId === empty.id)).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);

    const titledOnly = await core.createMind({ folderId: harbourId, title: "Q3 Review" });
    const titledClient = await connectToMind(core, titledOnly.id);
    await writeMind(titledClient, [
      {
        type: "heading",
        attrs: { id: "draft-heading-1", level: 1 },
        content: [{ type: "text", text: "Q3 Review" }],
      },
      note(""),
    ]);
    onTestFinished(() => titledClient.doc.destroy());

    await core.askInNote({ mindId: titledOnly.id, words: "try versionless on heading only" });
    await titledMid.at;
    const titledSnaps = await core.noteDrafts();
    expect(titledSnaps).toHaveLength(1);
    expect(titledSnaps[0]).toMatchObject({
      mindId: titledOnly.id,
      mode: "apply",
      parts: [
        {
          index: 0,
          anchor: { kind: "after", blockId: "draft-heading-1" },
          text: "Direct streamed opening.",
        },
      ],
    });
    titledRelease.open();
    await ended(2);
    expect(drafts.some((e) => e.kind === "landing" && e.mindId === titledOnly.id)).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);

    const storedTitle = await core.createMind({ folderId: harbourId, title: "Q3 Review" });
    const storedClient = await connectToMind(core, storedTitle.id);
    await writeMind(storedClient, [note("")]);
    onTestFinished(() => storedClient.doc.destroy());

    await core.askInNote({ mindId: storedTitle.id, words: "try versionless on stored title" });
    await storedMid.at;
    const storedSnaps = await core.noteDrafts();
    expect(storedSnaps).toHaveLength(1);
    expect(storedSnaps[0]).toMatchObject({
      mindId: storedTitle.id,
      mode: "apply",
      parts: [{ index: 0, anchor: { kind: "top" }, text: "Direct streamed opening." }],
    });
    storedRelease.open();
    await ended(3);
    expect(drafts.some((e) => e.kind === "landing" && e.mindId === storedTitle.id)).toBe(true);
    expect(await core.noteDrafts()).toEqual([]);

    const codeOnly = await core.createMind({ folderId: harbourId });
    const codeClient = await connectToMind(core, codeOnly.id);
    await writeMind(codeClient, [
      {
        type: "codeBlock",
        attrs: { id: "draft-code-1", language: "ts" },
        content: [{ type: "text", text: "const x = 1;" }],
      },
    ]);
    onTestFinished(() => codeClient.doc.destroy());

    await core.askInNote({ mindId: codeOnly.id, words: "try versionless on code block" });
    await codeMid.at;
    expect(await core.noteDrafts()).toEqual([]);
    codeRelease.open();
    await ended(4);
    expect(drafts.some((e) => e.mindId === codeOnly.id)).toBe(false);
  });

  // protects=a streamed Claude Code call cut off mid-word, mid-escape (\\, \\u00, lone high surrogate), or mid-table (ASCII | and full-width ｜) through core.askInNote decodes only complete characters, leaks nothing to Word/Markdown export, and clears cleanly on core.stopInNote (#4046); fails_when=partial escapes/surrogates leak, exports include draft text, or Stop leaves a draft behind
  it("handles streamed calls cut off mid-word, mid-escape, and mid-table through core.askInNote (#4046)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "own-ai-cutoff-core-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const bin = join(dir, "bin");
    const conversations = join(dir, "conv");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(bin, { recursive: true });
    mkdirSync(conversations, { recursive: true });

    const scriptPath = join(bin, "fake-claude-cutoff.mjs");
    const versionFile = join(dir, "version.txt");
    await writeFile(
      scriptPath,
      `import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.1.330 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" || args[0] === "purge") process.exit(0);
const say = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
const part = (event) => say({ type: "stream_event", event });
const CUTOFFS = {
  "cut-mid-word": ['"text":"North Harbor winter ', 'cross'],
  "cut-mid-escape": ['"text":"Line 1 \\\\"ok\\\\"\\\\nLine 2 \\\\u00e9 ', '\\\\', 'u00'],
  "cut-mid-surrogate": ['"text":"Ferry ', '\\\\uD83D'],
  "cut-mid-table-ascii": ['"text":"| Port | Trips |\\\\n| --- | --- |\\\\n| North | 900 |\\\\n| South |'],
  "cut-mid-table-fw": ['"text":"｜ 港口 ｜ 班次 ｜\\\\n｜ --- ｜ --- ｜\\\\n｜ 北港 ｜ 900 ｜\\\\n｜ 南港 ｜'],
};
const rl = createInterface({ input: process.stdin });
rl.on("close", () => process.exit(0));
rl.on("line", (line) => {
  const v = JSON.parse(line);
  if (v.type === "control_request") {
    if (v.request?.subtype === "interrupt") { process.exit(0); }
    say({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: { models: [], current_permission_mode: "default", hooks_applied: true, hook_on_failure_supported: true } } });
    return;
  }
  if (v.type !== "user") return;
  say({ ...v, isReplay: true });
  const rawContent = v.message?.content;
  const text = typeof rawContent === "string"
    ? rawContent
    : Array.isArray(rawContent)
      ? rawContent.map((b) => (typeof b?.text === "string" ? b.text : "")).join("\\n")
      : "";
  const mindId = text.match(/mindId: ([^)]+)\\)/)?.[1] ?? "";
  const noteVersion = readFileSync(${JSON.stringify(versionFile)}, "utf8").trim();
  const key = Object.keys(CUTOFFS).find((k) => text.includes(k)) ?? "cut-mid-word";
  say({ type: "system", subtype: "init", session_id: "sess-" + key, tools: ["mcp__incarnamind__propose_changes"], mcp_servers: [{ name: "incarnamind", status: "connected" }], model: "claude-sonnet-5-5" });
  part({ type: "message_start", message: {} });
  part({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_" + key, name: "mcp__incarnamind__propose_changes", input: {} } });
  const pieces = ['{"mindId":"' + mindId + '","version":"' + noteVersion + '","changes":[{"paragraph":"¶end+",', ...CUTOFFS[key]];
  for (const piece of pieces) {
    part({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: piece } });
  }
  // Hold open until core.stopInNote aborts the child process (call cut off mid-stream).
});
`,
    );

    const command = process.platform === "win32" ? join(bin, "claude.cmd") : join(bin, "claude");
    if (process.platform === "win32") {
      await writeFile(command, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
    } else {
      await writeFile(command, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`);
      await chmod(command, 0o755);
    }

    const ownAi = createOwnAi({ conversations, command });
    const { core, mindId, harbourId, mindClient, drafts, ended } = await setupEnv(ownAi);
    const reader = await core.connectAgent({
      name: "Cutoff reader",
      client: "other",
      folderIds: [harbourId],
      propose: false,
    });
    const readerAgent = await connectModernAgent(reader.launch);
    const readNote = structured<{ version: string }>(
      await readerAgent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    await readerAgent.close();
    await writeFile(versionFile, readNote.version);

    const cases: {
      tag: string;
      expectedDraft: string;
      leakNeedle: string;
      tableRows?: number;
    }[] = [
      {
        tag: "cut-mid-word",
        expectedDraft: "North Harbor winter cross",
        leakNeedle: "North Harbor winter cross",
      },
      {
        tag: "cut-mid-escape",
        expectedDraft: 'Line 1 "ok"\nLine 2 é ',
        leakNeedle: "Line 1",
      },
      {
        tag: "cut-mid-surrogate",
        expectedDraft: "Ferry ",
        leakNeedle: "Ferry",
      },
      {
        tag: "cut-mid-table-ascii",
        expectedDraft: "| Port | Trips |\n| --- | --- |\n| North | 900 |\n| South |",
        leakNeedle: "South",
        tableRows: 2,
      },
      {
        tag: "cut-mid-table-fw",
        expectedDraft: "｜ 港口 ｜ 班次 ｜\n｜ --- ｜ --- ｜\n｜ 北港 ｜ 900 ｜\n｜ 南港 ｜",
        leakNeedle: "南港",
        tableRows: 2,
      },
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i];
      if (!c) continue;
      const beforeDraftEvents = drafts.length;
      const start = await core.askInNote({ mindId, words: `stream ${c.tag}` });
      await expect
        .poll(async () => (await core.noteDrafts())[0]?.parts[0]?.text ?? "")
        .toBe(c.expectedDraft);

      const snap = (await core.noteDrafts())[0];
      expect(snap?.mindId).toBe(mindId);
      expect(snap?.parts[0]?.text).not.toMatch(/\\u00|\uD83D/);
      if (c.tableRows !== undefined) {
        const blocks = markdownToBlocks(snap?.parts[0]?.text ?? "", {
          streaming: true,
          completeTableRows: true,
        });
        expect(blocks.find((b) => b.type === "table")?.content).toHaveLength(c.tableRows);
      }

      // Neither Markdown nor Word (.docx) export leaks any cut-off draft text.
      const md = new TextDecoder().decode(
        (await core.exportMind(mindId, { format: "markdown" })).data,
      );
      const docx = await core.exportMind(mindId, { format: "docx" });
      const wordXml = part(unzip(docx.data), "word/document.xml");
      expect(md).not.toContain(c.leakNeedle);
      expect(wordXml).toContain("Opening paragraph.");
      expect(wordXml).not.toContain(c.leakNeedle);

      await core.stopInNote(convOf(start));
      await ended(i + 1);

      expect(await core.noteDrafts()).toEqual([]);
      expect(drafts.slice(beforeDraftEvents).some((e) => e.kind === "clear")).toBe(true);
      expect(readMind(mindClient).textContent).not.toContain(c.leakNeedle);
      const turns = await core.noteConversation(convOf(start));
      expect(turns.at(-1)).toMatchObject({ outcome: "stopped", changedCount: 0 });
    }
  });

  // protects=on a non-empty Note, ¶end+, ¶0+, ¶+, and chained ¶+ stay held until a valid version arrives, never flash on missing or old versions (whether old arrives first or after held text), and never flash when the resolved call would be refused (#4107); fails_when=versionless or stale-version drafts draw into a non-empty Note and vanish on refusal
  it("holds ¶end+, ¶0+, ¶+, and chained ¶+ on a non-empty Note until a valid version arrives, and never flashes on missing or old versions (#4107)", async () => {
    const checkGates = Array.from({ length: 12 }, () => gate());
    const finishRun = gate();
    let otherMindId = "";
    let beforeStaleReady = () => {};
    let staleEditDone = () => {};
    const waitForStaleEditTrigger = new Promise<void>((r) => {
      beforeStaleReady = r;
    });
    const waitForStaleEditDone = new Promise<void>((r) => {
      staleEditDone = r;
    });

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const readVer = async (id = targetId) =>
        structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: id, named: true } }),
        ).version;

      // 1. Missing version on non-empty Note: ¶end+, ¶0+, ¶+, and ¶end+ + chained ¶+ must stay held and never flash.
      const missingCases: Array<{
        callId: string;
        draftSteps: Array<{
          changes: Array<{ index: number; paragraph?: string; textDelta?: string }>;
        }>;
        toolChanges: Array<{ paragraph: string; text: string }>;
      }> = [
        {
          callId: "miss-end",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Missing ver end." }] },
          ],
          toolChanges: [{ paragraph: "¶end+", text: "Missing ver end." }],
        },
        {
          callId: "miss-zero",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶0+", textDelta: "Missing ver zero." }] },
          ],
          toolChanges: [{ paragraph: "¶0+", text: "Missing ver zero." }],
        },
        {
          callId: "miss-bare",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶+", textDelta: "Missing ver bare." }] },
          ],
          toolChanges: [{ paragraph: "¶+", text: "Missing ver bare." }],
        },
        {
          callId: "miss-chained",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Missing chain first." }] },
            { changes: [{ index: 1, paragraph: "¶+", textDelta: "Missing chain second." }] },
          ],
          toolChanges: [
            { paragraph: "¶end+", text: "Missing chain first." },
            { paragraph: "¶+", text: "Missing chain second." },
          ],
        },
      ];
      for (const mc of missingCases) {
        for (const step of mc.draftSteps) {
          request.progress?.({
            kind: "draft",
            callId: mc.callId,
            mindId: targetId,
            changes: step.changes,
          });
        }
        const refused = (await agent.callTool({
          name: "propose_changes",
          arguments: { mindId: targetId, changes: mc.toolChanges },
          _meta: { "claudecode/toolUseId": mc.callId },
        })) as { isError?: boolean };
        expect(refused.isError).toBe(true);
      }
      checkGates[0]?.reached();
      await checkGates[0]?.shut;

      // 2. Valid version arriving AFTER text: ¶end+, ¶0+, ¶+, and ¶end+ + chained ¶+ stay held, then flush and land cleanly.
      const validLateCases: Array<{
        gateHeld: number;
        gateFlushed: number;
        callId: string;
        draftSteps: Array<{
          changes: Array<{ index: number; paragraph?: string; textDelta?: string }>;
        }>;
        toolChanges: Array<{ paragraph: string; text: string }>;
      }> = [
        {
          gateHeld: 1,
          gateFlushed: 2,
          callId: "late-end",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Late end " }] },
            { changes: [{ index: 0, textDelta: "part two." }] },
          ],
          toolChanges: [{ paragraph: "¶end+", text: "Late end part two." }],
        },
        {
          gateHeld: 3,
          gateFlushed: 4,
          callId: "late-zero",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶0+", textDelta: "Late zero opening." }] },
          ],
          toolChanges: [{ paragraph: "¶0+", text: "Late zero opening." }],
        },
        {
          gateHeld: 5,
          gateFlushed: 6,
          callId: "late-bare",
          draftSteps: [{ changes: [{ index: 0, paragraph: "¶+", textDelta: "Late bare add." }] }],
          toolChanges: [{ paragraph: "¶+", text: "Late bare add." }],
        },
        {
          gateHeld: 7,
          gateFlushed: 8,
          callId: "late-chained",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Late chain first." }] },
            { changes: [{ index: 1, paragraph: "¶+", textDelta: "Late chain second." }] },
          ],
          toolChanges: [
            { paragraph: "¶end+", text: "Late chain first." },
            { paragraph: "¶+", text: "Late chain second." },
          ],
        },
      ];
      for (const vc of validLateCases) {
        const v = await readVer();
        for (const step of vc.draftSteps) {
          request.progress?.({
            kind: "draft",
            callId: vc.callId,
            mindId: targetId,
            changes: step.changes,
          });
        }
        checkGates[vc.gateHeld]?.reached();
        await checkGates[vc.gateHeld]?.shut;

        request.progress?.({
          kind: "draft",
          callId: vc.callId,
          mindId: targetId,
          version: v,
          changes: [],
        });
        checkGates[vc.gateFlushed]?.reached();
        await checkGates[vc.gateFlushed]?.shut;

        const res = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: { mindId: targetId, version: v, changes: vc.toolChanges },
            _meta: { "claudecode/toolUseId": vc.callId },
          }),
        );
        expect(res.status).toBe("applied");
      }

      // 3. Old version arriving BEFORE text (with version omitted on later chunks, matching StreamedWriteParser)
      //    and an old version whose named paragraphs the User replaced, arriving AFTER held text: never shown.
      const vBeforeEdit = await readVer();
      beforeStaleReady();
      await waitForStaleEditDone;

      const oldCases: Array<{
        callId: string;
        version: string;
        versionFirst: boolean;
        draftSteps: Array<{
          changes: Array<{ index: number; paragraph?: string; textDelta?: string }>;
        }>;
        toolChanges: Array<{ paragraph: string; text: string }>;
      }> = [
        {
          callId: "old-first-end",
          version: "unknown-old-version",
          versionFirst: true,
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Old first end." }] },
          ],
          toolChanges: [{ paragraph: "¶end+", text: "Old first end." }],
        },
        {
          callId: "old-first-chained",
          version: vBeforeEdit,
          versionFirst: true,
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶1+", textDelta: "Old first chain 1." }] },
            { changes: [{ index: 1, paragraph: "¶+", textDelta: "Old first chain 2." }] },
          ],
          toolChanges: [
            { paragraph: "¶1+", text: "Old first chain 1." },
            { paragraph: "¶+", text: "Old first chain 2." },
          ],
        },
        {
          callId: "old-late-end",
          version: vBeforeEdit,
          versionFirst: false,
          draftSteps: [{ changes: [{ index: 0, paragraph: "¶2+", textDelta: "Old late end." }] }],
          toolChanges: [{ paragraph: "¶2+", text: "Old late end." }],
        },
        {
          callId: "old-late-zero",
          version: vBeforeEdit,
          versionFirst: false,
          draftSteps: [{ changes: [{ index: 0, paragraph: "¶1", textDelta: "Old late zero." }] }],
          toolChanges: [{ paragraph: "¶1", text: "Old late zero." }],
        },
        {
          callId: "old-late-bare",
          version: vBeforeEdit,
          versionFirst: false,
          draftSteps: [{ changes: [{ index: 0, paragraph: "¶2", textDelta: "Old late bare." }] }],
          toolChanges: [{ paragraph: "¶2", text: "Old late bare." }],
        },
        {
          callId: "old-late-chained",
          version: vBeforeEdit,
          versionFirst: false,
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶1+", textDelta: "Old late chain 1." }] },
            { changes: [{ index: 1, paragraph: "¶+", textDelta: "Old late chain 2." }] },
          ],
          toolChanges: [
            { paragraph: "¶1+", text: "Old late chain 1." },
            { paragraph: "¶+", text: "Old late chain 2." },
          ],
        },
      ];
      for (const oc of oldCases) {
        if (oc.versionFirst) {
          request.progress?.({
            kind: "draft",
            callId: oc.callId,
            mindId: targetId,
            version: oc.version,
            changes: [],
          });
          for (const step of oc.draftSteps) {
            request.progress?.({
              kind: "draft",
              callId: oc.callId,
              mindId: targetId,
              changes: step.changes,
            });
          }
        } else {
          for (const step of oc.draftSteps) {
            request.progress?.({
              kind: "draft",
              callId: oc.callId,
              mindId: targetId,
              changes: step.changes,
            });
          }
          request.progress?.({
            kind: "draft",
            callId: oc.callId,
            mindId: targetId,
            version: oc.version,
            changes: [],
          });
        }
        const refused = (await agent.callTool({
          name: "propose_changes",
          arguments: { mindId: targetId, version: oc.version, changes: oc.toolChanges },
          _meta: { "claudecode/toolUseId": oc.callId },
        })) as { isError?: boolean };
        expect(refused.isError).toBe(true);
      }
      checkGates[9]?.reached();
      await checkGates[9]?.shut;

      // 4. Held text whose write will still be refused when the valid version arrives:
      //    4a. Mixed held batch with valid ¶end+ plus out-of-range ¶99.
      const vNow = await readVer();
      request.progress?.({
        kind: "draft",
        callId: "refused-mixed",
        mindId: targetId,
        changes: [
          { index: 0, paragraph: "¶end+", textDelta: "Would flash before ¶99 refusal." },
          { index: 1, paragraph: "¶99", textDelta: "Out of range." },
        ],
      });
      request.progress?.({
        kind: "draft",
        callId: "refused-mixed",
        mindId: targetId,
        version: vNow,
        changes: [],
      });
      const mixedRefused = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: vNow,
          changes: [
            { paragraph: "¶end+", text: "Would flash before ¶99 refusal." },
            { paragraph: "¶99", text: "Out of range." },
          ],
        },
        _meta: { "claudecode/toolUseId": "refused-mixed" },
      })) as { isError?: boolean };
      expect(mixedRefused.isError).toBe(true);
      checkGates[10]?.reached();
      await checkGates[10]?.shut;

      //    4b. Opening ¶+ after a waiting proposal on another Note (bareAddWaiting refusal).
      const vOther = await readVer(otherMindId);
      const waitRes = structured<{ version: string; status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: otherMindId,
            version: vOther,
            changes: [{ paragraph: "¶end+", text: "Pending proposal." }],
          },
        }),
      );
      expect(waitRes.status).toBe("waiting");
      request.progress?.({
        kind: "draft",
        callId: "refused-bare-waiting",
        mindId: otherMindId,
        changes: [{ index: 0, paragraph: "¶+", textDelta: "Should not flash after waiting." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "refused-bare-waiting",
        mindId: otherMindId,
        version: waitRes.version,
        changes: [],
      });
      const bareWaitingRefused = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: otherMindId,
          version: waitRes.version,
          changes: [{ paragraph: "¶+", text: "Should not flash after waiting." }],
        },
        _meta: { "claudecode/toolUseId": "refused-bare-waiting" },
      })) as { isError?: boolean };
      expect(bareWaitingRefused.isError).toBe(true);
      checkGates[11]?.reached();
      await checkGates[11]?.shut;

      await finishRun.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, harbourId, mindClient, drafts, ended } = await setupEnv(run);
    const other = await core.createMind({ title: "Other note", folderId: harbourId });
    otherMindId = other.id;
    const otherClient = await connectToMind(core, other.id);
    await writeMind(otherClient, [note("Other opening.")]);
    onTestFinished(() => otherClient.doc.destroy());

    await core.askInNote({ mindId, words: "exercise non-empty version table" });

    // Check 1: missing version — zero delta and zero clear events across all 4 anchor forms.
    await checkGates[0]?.at;
    expect(drafts).toEqual([]);
    expect(await core.noteDrafts()).toEqual([]);
    checkGates[0]?.open();

    // Check 2: valid late version — each held before version, then flushed & landed cleanly.
    const expectedLate = [
      { held: 1, flushed: 2, callId: "late-end", texts: ["Late end part two."], kinds: ["end"] },
      { held: 3, flushed: 4, callId: "late-zero", texts: ["Late zero opening."], kinds: ["top"] },
      { held: 5, flushed: 6, callId: "late-bare", texts: ["Late bare add."], kinds: ["end"] },
      {
        held: 7,
        flushed: 8,
        callId: "late-chained",
        texts: ["Late chain first.", "Late chain second."],
        kinds: ["end", "end"],
      },
    ];
    for (const exp of expectedLate) {
      await checkGates[exp.held]?.at;
      expect(await core.noteDrafts()).toEqual([]);
      expect(drafts.filter((e) => e.draftId.endsWith(`:${exp.callId}`))).toEqual([]);
      checkGates[exp.held]?.open();

      await checkGates[exp.flushed]?.at;
      const snaps = await core.noteDrafts();
      expect(snaps).toHaveLength(1);
      expect(snaps[0]?.parts.map((p) => p.text)).toEqual(exp.texts);
      expect(snaps[0]?.parts.map((p) => p.anchor.kind)).toEqual(exp.kinds);
      checkGates[exp.flushed]?.open();
    }

    // Trigger User edit so vBeforeEdit becomes old/stale.
    await waitForStaleEditTrigger;
    await writeMind(mindClient, [note("User edited opening."), note("User edited second.")]);
    staleEditDone();

    // Check 3: old versions (first and late) — zero delta and zero clear events.
    const cursorBeforeOld = drafts.length;
    await checkGates[9]?.at;
    const oldEvents = drafts
      .slice(cursorBeforeOld)
      .filter((e) => /:old-(first|late)-/.test(e.draftId));
    expect(oldEvents).toEqual([]);
    expect(await core.noteDrafts()).toEqual([]);
    checkGates[9]?.open();

    // Check 4a: mixed held batch with out-of-range ¶99 — never flashes.
    await checkGates[10]?.at;
    expect(drafts.filter((e) => e.draftId.endsWith(":refused-mixed"))).toEqual([]);
    expect(await core.noteDrafts()).toEqual([]);
    checkGates[10]?.open();

    // Check 4b: opening ¶+ after waiting proposal — never flashes.
    await checkGates[11]?.at;
    expect(drafts.filter((e) => e.draftId.endsWith(":refused-bare-waiting"))).toEqual([]);
    expect(await core.noteDrafts()).toEqual([]);
    checkGates[11]?.open();

    finishRun.open();
    await ended(1);
    expect(drafts.filter((e) => e.kind === "clear")).toEqual([]);
    expect(readMind(mindClient).textContent).toContain("User edited opening.");
    expect(readMind(mindClient).textContent).not.toContain("Missing ver");
    expect(readMind(mindClient).textContent).not.toContain("Old ");
  });

  // protects=on an empty Note, ¶end+, ¶0+, ¶+, and chained ¶+ stream at once when version is missing or arrives valid later, never show when an old version arrives first, and hold subsequent add chunks if an earlier invalid anchor is already held (#4107); fails_when=empty Note stalls waiting for version or flashes on an old version or invalid mixed batch
  it("empty Note streams ¶end+, ¶0+, ¶+, and chained ¶+ at once without version or with late valid version, and never shows with another Note's version (#4107)", async () => {
    const stepGates = Array.from({ length: 10 }, () => gate());
    const finishRun = gate();
    const emptyIds: Record<string, string> = {};

    const run = scriptedRunner(async (agent, request) => {
      // 1. Missing version on empty Notes: ¶end+, ¶0+, ¶+, and ¶end+ + chained ¶+ all stream at once and land cleanly.
      const missingCases = [
        {
          key: "missEnd",
          gateIdx: 0,
          callId: "empty-miss-end",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Empty end live." }] },
          ],
          toolChanges: [{ paragraph: "¶end+", text: "Empty end live." }],
        },
        {
          key: "missZero",
          gateIdx: 1,
          callId: "empty-miss-zero",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶0+", textDelta: "Empty zero live." }] },
          ],
          toolChanges: [{ paragraph: "¶0+", text: "Empty zero live." }],
        },
        {
          key: "missBare",
          gateIdx: 2,
          callId: "empty-miss-bare",
          draftSteps: [{ changes: [{ index: 0, paragraph: "¶+", textDelta: "Empty bare live." }] }],
          toolChanges: [{ paragraph: "¶+", text: "Empty bare live." }],
        },
        {
          key: "missChained",
          gateIdx: 3,
          callId: "empty-miss-chained",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Empty chain 1." }] },
            { changes: [{ index: 1, paragraph: "¶+", textDelta: "Empty chain 2." }] },
          ],
          toolChanges: [
            { paragraph: "¶end+", text: "Empty chain 1." },
            { paragraph: "¶+", text: "Empty chain 2." },
          ],
        },
      ];
      for (const mc of missingCases) {
        const id = emptyIds[mc.key] ?? "";
        for (const step of mc.draftSteps) {
          request.progress?.({
            kind: "draft",
            callId: mc.callId,
            mindId: id,
            changes: step.changes,
          });
        }
        stepGates[mc.gateIdx]?.reached();
        await stepGates[mc.gateIdx]?.shut;
        const res = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: { mindId: id, changes: mc.toolChanges },
            _meta: { "claudecode/toolUseId": mc.callId },
          }),
        );
        expect(res.status).toBe(id === mindIdOf(request) ? "applied" : "waiting");
      }

      // 2. Valid version arriving AFTER text on empty Notes: shown at once before version, then lands cleanly.
      const validLateCases = [
        {
          key: "lateEnd",
          gateIdx: 4,
          callId: "empty-late-end",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Empty late end." }] },
          ],
          toolChanges: [{ paragraph: "¶end+", text: "Empty late end." }],
        },
        {
          key: "lateZero",
          gateIdx: 5,
          callId: "empty-late-zero",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶0+", textDelta: "Empty late zero." }] },
          ],
          toolChanges: [{ paragraph: "¶0+", text: "Empty late zero." }],
        },
        {
          key: "lateBare",
          gateIdx: 6,
          callId: "empty-late-bare",
          draftSteps: [{ changes: [{ index: 0, paragraph: "¶+", textDelta: "Empty late bare." }] }],
          toolChanges: [{ paragraph: "¶+", text: "Empty late bare." }],
        },
        {
          key: "lateChained",
          gateIdx: 7,
          callId: "empty-late-chained",
          draftSteps: [
            { changes: [{ index: 0, paragraph: "¶end+", textDelta: "Empty late chain 1." }] },
            { changes: [{ index: 1, paragraph: "¶+", textDelta: "Empty late chain 2." }] },
          ],
          toolChanges: [
            { paragraph: "¶end+", text: "Empty late chain 1." },
            { paragraph: "¶+", text: "Empty late chain 2." },
          ],
        },
      ];
      for (const vc of validLateCases) {
        const id = emptyIds[vc.key] ?? "";
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: id, named: true } }),
        );
        for (const step of vc.draftSteps) {
          request.progress?.({
            kind: "draft",
            callId: vc.callId,
            mindId: id,
            changes: step.changes,
          });
        }
        stepGates[vc.gateIdx]?.reached();
        await stepGates[vc.gateIdx]?.shut;
        request.progress?.({
          kind: "draft",
          callId: vc.callId,
          mindId: id,
          version: read.version,
          changes: [],
        });
        const res = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: { mindId: id, version: read.version, changes: vc.toolChanges },
            _meta: { "claudecode/toolUseId": vc.callId },
          }),
        );
        expect(res.status).toBe(id === mindIdOf(request) ? "applied" : "waiting");
      }

      // 3. Another Note's version arriving BEFORE text on an empty Note (schema order): never shown for any anchor form.
      const oldEmptyId = emptyIds.oldEmpty ?? "";
      const otherNote = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mindIdOf(request), named: true },
        }),
      );
      for (const [callId, changes] of [
        ["empty-old-end", [{ index: 0, paragraph: "¶end+", textDelta: "Old empty end." }]],
        ["empty-old-zero", [{ index: 0, paragraph: "¶0+", textDelta: "Old empty zero." }]],
        ["empty-old-bare", [{ index: 0, paragraph: "¶+", textDelta: "Old empty bare." }]],
        [
          "empty-old-chained",
          [
            { index: 0, paragraph: "¶end+", textDelta: "Old empty chain 1." },
            { index: 1, paragraph: "¶+", textDelta: "Old empty chain 2." },
          ],
        ],
      ] as const) {
        request.progress?.({
          kind: "draft",
          callId,
          mindId: oldEmptyId,
          version: otherNote.version,
          changes: [],
        });
        for (const ch of changes) {
          request.progress?.({ kind: "draft", callId, mindId: oldEmptyId, changes: [ch] });
        }
        const refused = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: oldEmptyId,
            version: otherNote.version,
            changes: changes.map((c) => ({ paragraph: c.paragraph, text: c.textDelta })),
          },
          _meta: { "claudecode/toolUseId": callId },
        })) as { isError?: boolean };
        expect(refused.isError).toBe(true);
      }
      stepGates[8]?.reached();
      await stepGates[8]?.shut;

      // 4. Versionless mixed invalid call on empty Note: ¶1 held -> following ¶end+ and ¶+ must also stay held.
      request.progress?.({
        kind: "draft",
        callId: "empty-mixed-invalid",
        mindId: oldEmptyId,
        changes: [
          { index: 0, paragraph: "¶1", textDelta: "Invalid first-write rewrite." },
          { index: 1, paragraph: "¶end+", textDelta: "Must stay held behind ¶1." },
          { index: 2, paragraph: "¶+", textDelta: "Must also stay held." },
        ],
      });
      const mixedDenied = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: oldEmptyId,
          changes: [
            { paragraph: "¶1", text: "Invalid first-write rewrite." },
            { paragraph: "¶end+", text: "Must stay held behind ¶1." },
            { paragraph: "¶+", text: "Must also stay held." },
          ],
        },
        _meta: { "claudecode/toolUseId": "empty-mixed-invalid" },
      })) as { isError?: boolean };
      expect(mixedDenied.isError).toBe(true);
      stepGates[9]?.reached();
      await stepGates[9]?.shut;

      await finishRun.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, harbourId, drafts, ended } = await setupEnv(run);
    for (const key of [
      "missEnd",
      "missZero",
      "missBare",
      "missChained",
      "lateEnd",
      "lateZero",
      "lateBare",
      "lateChained",
      "oldEmpty",
    ]) {
      const m = await core.createMind({ folderId: harbourId });
      const client = await connectToMind(core, m.id);
      await writeMind(client, [note("")]);
      onTestFinished(() => client.doc.destroy());
      emptyIds[key] = m.id;
    }

    await core.askInNote({
      mindId: emptyIds.missEnd ?? mindId,
      words: "exercise empty-note version table",
    });

    // All 4 missing-version and all 4 late-valid-version empty-Note cases draw IMMEDIATELY before version!
    const immediateExpectations = [
      { gateIdx: 0, key: "missEnd", texts: ["Empty end live."] },
      { gateIdx: 1, key: "missZero", texts: ["Empty zero live."] },
      { gateIdx: 2, key: "missBare", texts: ["Empty bare live."] },
      { gateIdx: 3, key: "missChained", texts: ["Empty chain 1.", "Empty chain 2."] },
      { gateIdx: 4, key: "lateEnd", texts: ["Empty late end."] },
      { gateIdx: 5, key: "lateZero", texts: ["Empty late zero."] },
      { gateIdx: 6, key: "lateBare", texts: ["Empty late bare."] },
      { gateIdx: 7, key: "lateChained", texts: ["Empty late chain 1.", "Empty late chain 2."] },
    ];
    for (const exp of immediateExpectations) {
      await stepGates[exp.gateIdx]?.at;
      const snaps = await core.noteDrafts();
      const match = snaps.find((s) => s.mindId === emptyIds[exp.key]);
      expect(match?.parts.map((p) => p.text)).toEqual(exp.texts);
      stepGates[exp.gateIdx]?.open();
    }

    // Old version arriving first on empty Note: zero delta / zero clear events.
    await stepGates[8]?.at;
    expect(drafts.filter((e) => e.mindId === emptyIds.oldEmpty)).toEqual([]);
    stepGates[8]?.open();

    // Mixed invalid versionless batch on empty Note: zero delta / zero clear events.
    await stepGates[9]?.at;
    expect(drafts.filter((e) => e.mindId === emptyIds.oldEmpty)).toEqual([]);
    stepGates[9]?.open();

    finishRun.open();
    await ended(1);
    expect(drafts.filter((e) => e.kind === "clear")).toEqual([]);
  });

  // protects=holding ¶end+ on a non-empty Note adds zero delay when version arrives first, flushes at the exact tick version arrives when version is last (matching ¶1), and keeps empty-Note streaming at 0 ms (#4107); fails_when=first-shown latency regresses on valid writes
  it("measures time to first shown text with a fake clock for version arriving first and arriving last (#4107)", async () => {
    const ready = gate();
    const done = gate();
    let emptyMindId = "";
    let validVersion = "";
    let emitDraft:
      | ((step: {
          callId: string;
          mindId: string;
          version?: string;
          changes: Array<{ index: number; paragraph?: string; textDelta?: string }>;
        }) => void)
      | null = null;

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );
      validVersion = read.version;
      emitDraft = (step) => request.progress?.({ kind: "draft", ...step });
      ready.reached();
      await done.shut;
      return { kind: "finished", reply: "Measured." };
    });

    const { core, mindId, harbourId, ended } = await setupEnv(run);
    const emptyMind = await core.createMind({ folderId: harbourId });
    const emptyClient = await connectToMind(core, emptyMind.id);
    await writeMind(emptyClient, [note("")]);
    onTestFinished(() => emptyClient.doc.destroy());
    emptyMindId = emptyMind.id;

    await core.askInNote({ mindId, words: "measure first shown text timing" });
    await ready.at;

    const measure = (
      callId: string,
      schedule: Array<{
        atMs: number;
        mindId: string;
        version?: string;
        changes: Array<{ index: number; paragraph?: string; textDelta?: string }>;
      }>,
    ): number => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      let firstShownMs: number | null = null;
      const t0 = Date.now();
      const unsub = core.on("agents.noteDraft", (event) => {
        if (
          event.kind === "delta" &&
          event.draftId.endsWith(`:${callId}`) &&
          firstShownMs === null
        ) {
          firstShownMs = Date.now() - t0;
        }
      });
      try {
        for (const item of schedule) {
          setTimeout(() => {
            emitDraft?.({
              callId,
              mindId: item.mindId,
              ...(item.version !== undefined ? { version: item.version } : {}),
              changes: item.changes,
            });
          }, item.atMs);
        }
        const maxMs = Math.max(...schedule.map((s) => s.atMs));
        vi.advanceTimersByTime(maxMs);
      } finally {
        unsub();
        vi.useRealTimers();
      }
      return firstShownMs ?? -1;
    };

    // 1. Non-empty Note, ¶end+, version arrives first at 0 ms, first text chunk at 40 ms.
    const versionFirstMs = measure("speed-ver-first", [
      { atMs: 0, mindId, version: validVersion, changes: [] },
      { atMs: 40, mindId, changes: [{ index: 0, paragraph: "¶end+", textDelta: "First words" }] },
      { atMs: 80, mindId, changes: [{ index: 0, textDelta: " more." }] },
    ]);

    // 2. Non-empty Note, ¶end+, text arrives at 0 ms & 40 ms, valid version arrives last at 100 ms.
    const versionLastEndMs = measure("speed-ver-last-end", [
      { atMs: 0, mindId, changes: [{ index: 0, paragraph: "¶end+", textDelta: "First words" }] },
      { atMs: 40, mindId, changes: [{ index: 0, textDelta: " more." }] },
      { atMs: 100, mindId, version: validVersion, changes: [] },
    ]);

    // 3. Non-empty Note, ¶1 baseline, text arrives at 0 ms & 40 ms, valid version arrives last at 100 ms.
    const versionLastRewriteMs = measure("speed-ver-last-rewrite", [
      { atMs: 0, mindId, changes: [{ index: 0, paragraph: "¶1", textDelta: "Rewritten" }] },
      { atMs: 40, mindId, changes: [{ index: 0, textDelta: " line." }] },
      { atMs: 100, mindId, version: validVersion, changes: [] },
    ]);

    // 4. Empty Note, ¶end+, version omitted, text arrives at 0 ms.
    const emptyNoteMs = measure("speed-empty-end", [
      {
        atMs: 0,
        mindId: emptyMindId,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Hi" }],
      },
    ]);

    console.log(
      `[4107-fake-clock-ms] ${JSON.stringify({
        versionFirstMs,
        versionLastEndMs,
        versionLastRewriteMs,
        emptyNoteMs,
      })}`,
    );

    expect(versionFirstMs).toBe(40);
    expect(versionLastEndMs).toBe(100);
    expect(versionLastRewriteMs).toBe(100);
    expect(emptyNoteMs).toBe(0);

    done.open();
    await ended(1);
  });

  // protects=two propose_changes writes in one turn share the conversation's active AgentAccess (holding ownPending) across both conversationGrant and conversationLease so a second bare ¶+ after the first lands streams right after the first write's block and lands cleanly (#4047); fails_when=draftTarget falls back to a fresh AgentAccess without ownPending so the second bare ¶+ drops or fails to anchor
  it("shares the conversation's active access across two writes in one turn so a second bare ¶+ streams and lands (#4047)", async () => {
    for (const mode of ["grant", "lease"] as const) {
      const firstLanded = gate();
      const readFirstBlock = gate();
      const secondMid = gate();
      const secondRelease = gate();
      const emptySecondMid = gate();
      const emptySecondRelease = gate();

      const runnerBase = scriptedRunner(async (agent, request) => {
        const targetId = mindIdOf(request);
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
        );
        const isFirstRun = read.version !== "";
        if (isFirstRun && targetId === frontId) {
          // Write 1 on non-empty front User Note -> pending in Yjs under turn's ownPending.
          const w1 = structured<{ status: string; version: string; wrote: string[] }>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: targetId,
                version: read.version,
                changes: [{ paragraph: "¶end+", text: `First write (${mode}).` }],
              },
            }),
          );
          expect(w1.status).toBe("applied");
          firstLanded.reached();
          await readFirstBlock.shut;

          // Write 2 in the SAME turn, opening with bare ¶+ against w1.version!
          request.progress?.({
            kind: "draft",
            callId: `c-second-bare-${mode}`,
            mindId: targetId,
            version: w1.version,
            changes: [{ index: 0, paragraph: "¶+", textDelta: `Second bare (${mode}).` }],
          });
          secondMid.reached();
          await secondRelease.shut;
          const w2 = structured<{ status: string; version: string; wrote: string[] }>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: targetId,
                version: w1.version,
                changes: [{ paragraph: "¶+", text: `Second bare (${mode}).` }],
              },
              _meta: { "claudecode/toolUseId": `c-second-bare-${mode}` },
            }),
          );
          expect(w2.status).toBe("applied");
          expect(w2.wrote).toContain("¶5");
          return { kind: "finished", reply: "Two writes landed." };
        }

        // Empty front User Note: write 1 creates the only block (pending in ownPending),
        // write 2 streams bare ¶+ in the same turn.
        const e1 = structured<{ status: string; version: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetId,
              changes: [{ paragraph: "¶0+", text: "First in empty note." }],
            },
          }),
        );
        expect(e1.status).toBe("applied");
        request.progress?.({
          kind: "draft",
          callId: "c-empty-second-bare",
          mindId: targetId,
          version: e1.version,
          changes: [{ index: 0, paragraph: "¶+", textDelta: "Second bare in empty note." }],
        });
        emptySecondMid.reached();
        await emptySecondRelease.shut;
        const e2 = structured<{ status: string; wrote: string[] }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetId,
              version: e1.version,
              changes: [{ paragraph: "¶+", text: "Second bare in empty note." }],
            },
            _meta: { "claudecode/toolUseId": "c-empty-second-bare" },
          }),
        );
        expect(e2.status).toBe("applied");
        expect(e2.wrote).toContain("¶2");
        return { kind: "finished", reply: "Empty two writes landed." };
      });
      const runner: OwnAiRunner =
        mode === "lease" ? { ...runnerBase, closeWarm: async () => {} } : runnerBase;

      const { core, mindId, harbourId, mindClient, drafts, ended } = await setupEnv(runner);
      const frontId = mindId;

      await core.askInNote({ mindId, words: `two writes (${mode})` });
      await firstLanded.at;
      const docAfterW1 = readMind(mindClient);
      const firstBlockId = String(docAfterW1.child(docAfterW1.childCount - 1).attrs.id ?? "");
      expect(firstBlockId).toBeTruthy();
      readFirstBlock.open();

      await secondMid.at;
      const snaps = await core.noteDrafts();
      expect(snaps).toHaveLength(1);
      expect(snaps[0]).toMatchObject({
        mindId,
        mode: "apply",
        parts: [
          {
            index: 0,
            anchor: { kind: "after", blockId: firstBlockId },
            remove: false,
            text: `Second bare (${mode}).`,
          },
        ],
      });
      secondRelease.open();
      await ended(1);

      expect(
        drafts.some(
          (e) =>
            e.kind === "landing" &&
            e.mindId === mindId &&
            e.draftId.endsWith(`:c-second-bare-${mode}`),
        ),
      ).toBe(true);
      expect(drafts.filter((e) => e.kind === "clear")).toEqual([]);

      // Also verify an empty front User Note whose only block is write 1's ownPending proposal.
      if (mode === "grant") {
        const emptyMind = await core.createMind({ folderId: harbourId });
        const emptyClient = await connectToMind(core, emptyMind.id);
        await writeMind(emptyClient, [note("")]);
        onTestFinished(() => emptyClient.doc.destroy());

        await core.askInNote({ mindId: emptyMind.id, words: "two writes in empty note" });
        await emptySecondMid.at;
        const emptyDoc = readMind(emptyClient);
        let emptyFirstId = "";
        emptyDoc.forEach((child) => {
          if (child.textContent.includes("First in empty note.")) {
            emptyFirstId = String(child.attrs.id ?? "");
          }
        });
        expect(emptyFirstId).toBeTruthy();
        const emptySnaps = await core.noteDrafts();
        expect(emptySnaps).toHaveLength(1);
        expect(emptySnaps[0]).toMatchObject({
          mindId: emptyMind.id,
          mode: "apply",
          parts: [
            {
              index: 0,
              anchor: { kind: "after", blockId: emptyFirstId },
              remove: false,
              text: "Second bare in empty note.",
            },
          ],
        });
        emptySecondRelease.open();
        await ended(2);
        expect(
          drafts.some(
            (e) =>
              e.kind === "landing" &&
              e.mindId === emptyMind.id &&
              e.draftId.endsWith(":c-empty-second-bare"),
          ),
        ).toBe(true);
        expect(drafts.filter((e) => e.kind === "clear")).toEqual([]);
      }
    }
  });

  // protects=streamed drafts evaluate the exact same version and placement rules as resolveBuiltOnTold + placeChanges so draft visibility, anchor placement, and mode never drift from landed writes (#4047); fails_when=a draft draws when propose_changes refuses (reach/users change, removed title ¶0+, duplicate target, remove on +, >100 char version, no-record bare ¶+) or anchors/modes differently (TOP_ENDED_AT on titled Note, reviseProposal waiting mode)
  it("follows the same version, anchor, and placement rules as landed writes (#4047)", async () => {
    const reachCreated = gate();
    const reachCited = gate();
    const reachReady = gate();
    const reachMoved = gate();
    const reachChecked = gate();
    const usersReady = gate();
    const usersChanged = gate();
    const usersChecked = gate();
    const titleRemoveReady = gate();
    const titleRemoved = gate();
    const titleChecked = gate();
    const topTitledReady = gate();
    const topTitledAccepted = gate();
    const topTitledMid = gate();
    const topTitledRelease = gate();
    const dupAndRemoveChecked = gate();
    const reviseMid = gate();
    const reviseRelease = gate();
    const noRecordReady = gate();
    const noRecordRelease = gate();
    const finishAll = gate();

    let titledMindId = "";
    let topTitledMindId = "";
    let reviseMindId = "";
    let emptyNoRecordMindId = "";
    let reachMindId = "";
    let usersMindId = "";
    let emptyNoRecordVersion = "";
    let runCount = 0;

    const run = scriptedRunner(async (agent, request) => {
      runCount += 1;
      const targetId = mindIdOf(request);

      if (runCount === 1) {
        // 1. Cited-Document reach changed (was?.reach !== is?.reach with unchanged settled.version).
        const createdReach = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Cited reach note",
              markdown: "Ferries carried 212,000 passengers.",
            },
          }),
        );
        reachMindId = createdReach.mindId;
        reachCreated.reached();
        await reachCited.shut;
        const readReach = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: reachMindId, named: true },
          }),
        );
        reachReady.reached();
        await reachMoved.shut;

        // Rewrite & remove of ¶1 must neither draw nor land; ¶1+ add must draw and land.
        request.progress?.({
          kind: "draft",
          callId: "reach-rewrite",
          mindId: reachMindId,
          version: readReach.version,
          changes: [{ index: 0, paragraph: "¶1", textDelta: "Rewrite out-of-reach cite." }],
        });
        const reachRewriteRes = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: reachMindId,
            version: readReach.version,
            changes: [{ paragraph: "¶1", text: "Rewrite out-of-reach cite." }],
          },
          _meta: { "claudecode/toolUseId": "reach-rewrite" },
        })) as { isError?: boolean };
        expect(reachRewriteRes.isError).toBe(true);

        request.progress?.({
          kind: "draft",
          callId: "reach-remove",
          mindId: reachMindId,
          version: readReach.version,
          changes: [{ index: 0, paragraph: "¶1", remove: true }],
        });
        const reachRemoveRes = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: reachMindId,
            version: readReach.version,
            changes: [{ paragraph: "¶1", remove: true }],
          },
          _meta: { "claudecode/toolUseId": "reach-remove" },
        })) as { isError?: boolean };
        expect(reachRemoveRes.isError).toBe(true);

        request.progress?.({
          kind: "draft",
          callId: "reach-add",
          mindId: reachMindId,
          version: readReach.version,
          changes: [{ index: 0, paragraph: "¶1+", textDelta: "Allowed add after ¶1." }],
        });
        const reachAddRes = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: reachMindId,
              version: readReach.version,
              changes: [{ paragraph: "¶1+", text: "Allowed add after ¶1." }],
            },
            _meta: { "claudecode/toolUseId": "reach-add" },
          }),
        );
        expect(reachAddRes.status).toBe("applied");
        reachChecked.reached();
        await reachChecked.shut;

        // 2. User-run attribution changed on identical words (was?.users !== is?.users).
        const createdUsers = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: { title: "Users mark note", markdown: "AI drafted sentence." },
          }),
        );
        usersMindId = createdUsers.mindId;
        const readUsers = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: usersMindId, named: true },
          }),
        );
        usersReady.reached();
        await usersChanged.shut;

        request.progress?.({
          kind: "draft",
          callId: "users-rewrite",
          mindId: usersMindId,
          version: readUsers.version,
          changes: [{ index: 0, paragraph: "¶1", textDelta: "Overwrite user-attributed words." }],
        });
        const usersRewriteRes = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: usersMindId,
            version: readUsers.version,
            changes: [{ paragraph: "¶1", text: "Overwrite user-attributed words." }],
          },
          _meta: { "claudecode/toolUseId": "users-rewrite" },
        })) as { isError?: boolean };
        expect(usersRewriteRes.isError).toBe(true);

        request.progress?.({
          kind: "draft",
          callId: "users-add",
          mindId: usersMindId,
          version: readUsers.version,
          changes: [{ index: 0, paragraph: "¶1+", textDelta: "Allowed add after user paragraph." }],
        });
        const usersAddRes = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: usersMindId,
              version: readUsers.version,
              changes: [{ paragraph: "¶1+", text: "Allowed add after user paragraph." }],
            },
            _meta: { "claudecode/toolUseId": "users-add" },
          }),
        );
        expect(usersAddRes.status).toBe("applied");
        usersChecked.reached();
        await usersChecked.shut;

        // 3. Removed title ¶0 via accepted waiting proposal -> ¶0+ must neither draw nor land.
        const readTitled = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: titledMindId, named: true },
          }),
        );
        const waitRemoveTitle = structured<{ version: string; status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: titledMindId,
              version: readTitled.version,
              changes: [{ paragraph: "¶0", remove: true }],
            },
          }),
        );
        expect(waitRemoveTitle.status).toBe("waiting");
        titleRemoveReady.reached();
        await titleRemoved.shut;

        request.progress?.({
          kind: "draft",
          callId: "removed-title-zero-plus",
          mindId: titledMindId,
          version: waitRemoveTitle.version,
          changes: [{ index: 0, paragraph: "¶0+", textDelta: "After removed title." }],
        });
        const zeroPlusRefused = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: titledMindId,
            version: waitRemoveTitle.version,
            changes: [{ paragraph: "¶0+", text: "After removed title." }],
          },
          _meta: { "claudecode/toolUseId": "removed-title-zero-plus" },
        })) as { isError?: boolean };
        expect(zeroPlusRefused.isError).toBe(true);
        titleChecked.reached();
        await titleChecked.shut;

        // 4. waitingEnd resolving to TOP_ENDED_AT on a now-titled Note -> anchors after ¶0, NOT top!
        const readTopTitled = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: topTitledMindId, named: true },
          }),
        );
        const waitTopTitled = structured<{ version: string; status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: topTitledMindId,
              version: readTopTitled.version,
              changes: [
                { paragraph: "¶0+", text: "# New Title" },
                { paragraph: "¶1", remove: true },
              ],
            },
          }),
        );
        expect(waitTopTitled.status).toBe("waiting");
        topTitledReady.reached();
        await topTitledAccepted.shut;

        request.progress?.({
          kind: "draft",
          callId: "top-titled-bare",
          mindId: topTitledMindId,
          version: waitTopTitled.version,
          changes: [{ index: 0, paragraph: "¶+", textDelta: "Under the new title." }],
        });
        topTitledMid.reached();
        await topTitledRelease.shut;
        const landedTopTitled = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: topTitledMindId,
              version: waitTopTitled.version,
              changes: [{ paragraph: "¶+", text: "Under the new title." }],
            },
            _meta: { "claudecode/toolUseId": "top-titled-bare" },
          }),
        );
        expect(landedTopTitled.status).toBe("waiting");

        // 5. Duplicate target (agents.propose.twice), remove on + forms, and >100-char version.
        const readFront = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
        );
        // 5a. Held duplicate [¶1, ¶1] followed by valid version -> never draws.
        request.progress?.({
          kind: "draft",
          callId: "dup-target",
          mindId: targetId,
          changes: [
            { index: 0, paragraph: "¶1", textDelta: "First rewrite." },
            { index: 1, paragraph: "¶1", textDelta: "Duplicate rewrite." },
          ],
        });
        request.progress?.({
          kind: "draft",
          callId: "dup-target",
          mindId: targetId,
          version: readFront.version,
          changes: [],
        });
        const dupRefused = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            version: readFront.version,
            changes: [
              { paragraph: "¶1", text: "First rewrite." },
              { paragraph: "¶1", text: "Duplicate rewrite." },
            ],
          },
          _meta: { "claudecode/toolUseId": "dup-target" },
        })) as { isError?: boolean };
        expect(dupRefused.isError).toBe(true);

        // 5b. remove: true on + anchors -> never draws, always refused.
        for (const [cid, para] of [
          ["rem-plus-num", "¶1+"],
          ["rem-plus-end", "¶end+"],
          ["rem-plus-zero", "¶0+"],
          ["rem-plus-bare", "¶+"],
        ] as const) {
          request.progress?.({
            kind: "draft",
            callId: cid,
            mindId: targetId,
            version: readFront.version,
            changes: [{ index: 0, paragraph: para, remove: true }],
          });
          const remRefused = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: targetId,
              version: readFront.version,
              changes: [{ paragraph: para, remove: true }],
            },
            _meta: { "claudecode/toolUseId": cid },
          })) as { isError?: boolean };
          expect(remRefused.isError).toBe(true);
        }

        // 5c. Overlong version (> 100 chars) -> never draws, refused.
        const longVersion = "v".repeat(101);
        request.progress?.({
          kind: "draft",
          callId: "overlong-ver",
          mindId: targetId,
          version: longVersion,
          changes: [{ index: 0, paragraph: "¶end+", textDelta: "Overlong version." }],
        });
        const longRefused = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            version: longVersion,
            changes: [{ paragraph: "¶end+", text: "Overlong version." }],
          },
          _meta: { "claudecode/toolUseId": "overlong-ver" },
        })) as { isError?: boolean };
        expect(longRefused.isError).toBe(true);

        // Also seed a waiting proposal on reviseMindId and read emptyNoRecordMindId's note.version
        // on this pairing so pairing 2 can exercise !then && note.version === version.
        const readRev = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: reviseMindId, named: true },
          }),
        );
        const waitRev = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: reviseMindId,
              version: readRev.version,
              changes: [{ paragraph: "¶1", text: "Waiting proposal to revise." }],
            },
          }),
        );
        expect(waitRev.status).toBe("waiting");
        const readEmpty = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: emptyNoRecordMindId, named: true },
          }),
        );
        emptyNoRecordVersion = readEmpty.version;

        dupAndRemoveChecked.reached();
        await dupAndRemoveChecked.shut;
        return { kind: "finished", reply: "Run 1 done." };
      }

      if (runCount === 2) {
        // 6. reviseProposal on front: draft uses mode "waiting" (matching landed write).
        const readRev = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: reviseMindId, named: true },
          }),
        );
        request.progress?.({
          kind: "draft",
          callId: "revise-draft",
          mindId: reviseMindId,
          version: readRev.version,
          changes: [{ index: 0, paragraph: "¶1", textDelta: "Revised waiting proposal." }],
        });
        reviseMid.reached();
        await reviseRelease.shut;
        const landedRev = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: reviseMindId,
              version: readRev.version,
              changes: [{ paragraph: "¶1", text: "Revised waiting proposal." }],
            },
            _meta: { "claudecode/toolUseId": "revise-draft" },
          }),
        );
        expect(landedRev.status).toBe("waiting");
        return { kind: "finished", reply: "Run 2 done." };
      }

      // 7. Run 3 (second pairing, no read_mind record for emptyNoRecordMindId):
      //    7a. Versionless ¶+ drawn on empty Note, then late no-record version arrives -> clears
      //        immediately on bareAddNoRecord (matching propose_changes refusal).
      request.progress?.({
        kind: "draft",
        callId: "norecord-bare-late",
        mindId: emptyNoRecordMindId,
        changes: [{ index: 0, paragraph: "¶+", textDelta: "Bare add without record." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "norecord-bare-late",
        mindId: emptyNoRecordMindId,
        version: emptyNoRecordVersion,
        changes: [],
      });
      const noRecordBareRefused = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: emptyNoRecordMindId,
          version: emptyNoRecordVersion,
          changes: [{ paragraph: "¶+", text: "Bare add without record." }],
        },
        _meta: { "claudecode/toolUseId": "norecord-bare-late" },
      })) as { isError?: boolean };
      expect(noRecordBareRefused.isError).toBe(true);

      //    7b. Versionless ¶end+ drawn on empty Note, then late no-record version arrives, then
      //        chained ¶+ arrives -> replay preserves index 0 so chained ¶+ stays shown & lands!
      request.progress?.({
        kind: "draft",
        callId: "norecord-chained-late",
        mindId: emptyNoRecordMindId,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "First no-record line." }],
      });
      request.progress?.({
        kind: "draft",
        callId: "norecord-chained-late",
        mindId: emptyNoRecordMindId,
        version: emptyNoRecordVersion,
        changes: [],
      });
      request.progress?.({
        kind: "draft",
        callId: "norecord-chained-late",
        mindId: emptyNoRecordMindId,
        changes: [{ index: 1, paragraph: "¶+", textDelta: "Chained no-record line." }],
      });
      noRecordReady.reached();
      await noRecordRelease.shut;
      const noRecordChainedLanded = structured<{ status: string }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: emptyNoRecordMindId,
            version: emptyNoRecordVersion,
            changes: [
              { paragraph: "¶end+", text: "First no-record line." },
              { paragraph: "¶+", text: "Chained no-record line." },
            ],
          },
          _meta: { "claudecode/toolUseId": "norecord-chained-late" },
        }),
      );
      expect(noRecordChainedLanded.status).toBe("applied");
      await finishAll.shut;
      return { kind: "finished", reply: "Run 3 done." };
    });

    const { core, mindId, harbourId, reportId, drafts, ended } = await setupEnv(run);
    const privateFolder = await core.createLibraryGroup({ name: "Unshared", description: "" });

    const titledMind = await core.createMind({ folderId: harbourId });
    titledMindId = titledMind.id;
    const titledClient = await connectToMind(core, titledMind.id);
    await writeMind(titledClient, [heading(1, "Old Title"), note("Body text.")]);
    onTestFinished(() => titledClient.doc.destroy());

    const topTitledMind = await core.createMind({ folderId: harbourId });
    topTitledMindId = topTitledMind.id;
    const topTitledClient = await connectToMind(core, topTitledMind.id);
    await writeMind(topTitledClient, [note("Only paragraph.")]);
    onTestFinished(() => topTitledClient.doc.destroy());

    const reviseMind = await core.createMind({ folderId: harbourId });
    reviseMindId = reviseMind.id;
    const reviseClient = await connectToMind(core, reviseMind.id);
    await writeMind(reviseClient, [note("Original paragraph.")]);
    onTestFinished(() => reviseClient.doc.destroy());

    const emptyNoRecordMind = await core.createMind({ folderId: harbourId });
    emptyNoRecordMindId = emptyNoRecordMind.id;
    const emptyNoRecordClient = await connectToMind(core, emptyNoRecordMind.id);
    await writeMind(emptyNoRecordClient, [note("")]);
    onTestFinished(() => emptyNoRecordClient.doc.destroy());

    await core.askInNote({ mindId, words: "exercise unified version rules" });

    // 1. Attach a Citation to the AI-created Note, then move Report.md out of shared folder ->
    //    flips was?.reach !== is?.reach.
    await reachCreated.at;
    const reachClient = await connectToMind(core, reachMindId);
    onTestFinished(() => reachClient.doc.destroy());
    const [reportDoc] = (await core.listDocuments()).filter((d) => d.id === reportId);
    const [passage] = await core.findPassages({
      mindId: reachMindId,
      text: "Ferries carried 212,000 passengers",
      scope: null,
    });
    editMind(reachClient, (blocks) =>
      blocks.map((block) =>
        block.content?.some((n) => n.text?.includes("Ferries carried 212,000 passengers."))
          ? {
              ...block,
              content: [
                ...(block.content ?? []),
                {
                  type: CITATION_NODE,
                  attrs: {
                    id: "cite-reach-1",
                    documentId: reportId,
                    documentName: reportDoc?.name ?? "Report",
                    contentHash: reportDoc?.contentHash ?? "",
                    passageId: passage?.passageId ?? "",
                    quote: "Ferries carried 212,000 passengers.",
                    check: "found",
                  },
                },
              ],
            }
          : block,
      ),
    );
    await reachClient.settled();
    reachCited.open();
    await reachReady.at;
    await core.assignDocumentGroup(reportId, privateFolder.id);
    reachMoved.open();
    await reachChecked.at;
    expect(drafts.filter((e) => e.draftId.endsWith(":reach-rewrite"))).toEqual([]);
    expect(drafts.filter((e) => e.draftId.endsWith(":reach-remove"))).toEqual([]);
    expect(drafts.some((e) => e.kind === "landing" && e.draftId.endsWith(":reach-add"))).toBe(true);
    reachChecked.open();

    // 2. Replace AI text mark with identical User-authored words -> flips was?.users !== is?.users.
    await usersReady.at;
    const usersClient = await connectToMind(core, usersMindId);
    onTestFinished(() => usersClient.doc.destroy());
    editMind(usersClient, (blocks) =>
      blocks.map((block) =>
        block.content?.some((n) => n.text?.includes("AI drafted sentence."))
          ? {
              ...block,
              content: block.content.map((n) => ({ type: "text", text: n.text ?? "" })),
            }
          : block,
      ),
    );
    usersChanged.open();
    await usersChecked.at;
    expect(drafts.filter((e) => e.draftId.endsWith(":users-rewrite"))).toEqual([]);
    expect(drafts.some((e) => e.kind === "landing" && e.draftId.endsWith(":users-add"))).toBe(true);
    usersChecked.open();

    // 3. Accept title removal -> ¶0+ against waitRemoveTitle.version must never draw.
    await titleRemoveReady.at;
    titledClient.doc.transact(() => resolveProposals(titledClient.blocks, () => true, "accept"));
    titleRemoved.open();
    await titleChecked.at;
    expect(drafts.filter((e) => e.draftId.endsWith(":removed-title-zero-plus"))).toEqual([]);
    titleChecked.open();

    // 4. Accept title insert + ¶1 removal -> bare ¶+ must anchor after new ¶0, NOT top.
    await topTitledReady.at;
    topTitledClient.doc.transact(() =>
      resolveProposals(topTitledClient.blocks, () => true, "accept"),
    );
    const newTitleId = String(readMind(topTitledClient).child(0).attrs.id ?? "");
    expect(newTitleId).toBeTruthy();
    topTitledAccepted.open();

    await topTitledMid.at;
    const topTitledSnaps = await core.noteDrafts();
    expect(topTitledSnaps).toHaveLength(1);
    expect(topTitledSnaps[0]?.parts[0]?.anchor).toEqual({ kind: "after", blockId: newTitleId });
    topTitledRelease.open();

    // 5. Duplicate target, remove on +, overlong version -> zero delta and zero clear events.
    await dupAndRemoveChecked.at;
    for (const cid of [
      "dup-target",
      "rem-plus-num",
      "rem-plus-end",
      "rem-plus-zero",
      "rem-plus-bare",
      "overlong-ver",
    ]) {
      expect(
        drafts.filter((e) => e.draftId.endsWith(`:${cid}`)),
        cid,
      ).toEqual([]);
    }
    dupAndRemoveChecked.open();
    await ended(1);

    // 6. Start a reviseProposal request on reviseMindId -> draft mode must be "waiting".
    const waitingRefs = pendingProposals(reviseClient.blocks);
    expect(waitingRefs.length).toBeGreaterThan(0);
    const reviseRequest = waitingRefs[0]?.request ?? "";
    const reviseIds = waitingRefs.map((ref) => ref.id);
    await core.askInNote({
      mindId: reviseMindId,
      words: "revise the waiting change",
      reviseProposal: { request: reviseRequest, ids: reviseIds },
    });
    await reviseMid.at;
    const reviseSnaps = await core.noteDrafts();
    expect(reviseSnaps).toHaveLength(1);
    expect(reviseSnaps[0]).toMatchObject({ mindId: reviseMindId, mode: "waiting" });
    reviseRelease.open();
    await ended(2);

    // 7. Second pairing with no read_mind record for emptyNoRecordMindId.
    const secondPairing = await core.connectAgent({
      name: "Claude Code Two",
      client: "claude-code",
      folderIds: [harbourId],
      propose: true,
    });
    await core.askInNote({
      mindId: emptyNoRecordMindId,
      words: "exercise no-record late version",
      pairingId: secondPairing.pairing.id,
    });
    await noRecordReady.at;
    // 7a cleared on late no-record version (bareAddNoRecord).
    expect(
      drafts.some((e) => e.kind === "clear" && e.draftId.endsWith(":norecord-bare-late")),
    ).toBe(true);
    // 7b stayed alive across late no-record version and chained ¶+!
    const noRecordSnaps = await core.noteDrafts();
    expect(noRecordSnaps).toHaveLength(1);
    expect(noRecordSnaps[0]?.parts.map((p) => p.text)).toEqual([
      "First no-record line.",
      "Chained no-record line.",
    ]);
    noRecordRelease.open();
    finishAll.open();
    await ended(3);
    expect(
      drafts.some((e) => e.kind === "landing" && e.draftId.endsWith(":norecord-chained-late")),
    ).toBe(true);
  });

  // protects=on an empty titled Note, ¶end+ and bare ¶+ anchor after the title heading (above the trailing empty line) where landing places them so text never jumps up when writing ends (#4392, #4505); fails_when=¶end+ or bare ¶+ anchors at kind:"end" below the empty line
  it("anchors ¶end+ and bare ¶+ after the title heading on an empty titled Note where they land", async () => {
    const endMid = gate();
    const endRelease = gate();
    const bareMid = gate();
    const bareRelease = gate();
    const run = scriptedRunner(async (agent, request) => {
      const targetMindId = mindIdOf(request);
      const isBare = request.prompt.includes("bare add");
      const paragraph = isBare ? "¶+" : "¶end+";
      const callId = isBare ? "titled-bare-end" : "titled-explicit-end";
      const mid = isBare ? bareMid : endMid;
      const release = isBare ? bareRelease : endRelease;
      request.progress?.({
        kind: "draft",
        callId,
        mindId: targetMindId,
        changes: [{ index: 0, paragraph, textDelta: "First body line." }],
      });
      mid.reached();
      await release.shut;
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetMindId,
          changes: [{ paragraph, text: "First body line." }],
        },
        _meta: { "claudecode/toolUseId": callId },
      });
      return { kind: "finished", reply: "Done." };
    });

    const { core, harbourId, drafts, ended } = await setupEnv(run);

    const endMind = await core.createMind({ folderId: harbourId, title: "Q4 Plan" });
    const endClient = await connectToMind(core, endMind.id);
    await writeMind(endClient, [
      {
        type: "heading",
        attrs: { id: "titled-end-heading", level: 1 },
        content: [{ type: "text", text: "Q4 Plan" }],
      },
      note(""),
    ]);
    onTestFinished(() => endClient.doc.destroy());

    await core.askInNote({ mindId: endMind.id, words: "explicit end add" });
    await endMid.at;
    const endSnaps = await core.noteDrafts();
    expect(endSnaps).toHaveLength(1);
    expect(endSnaps[0]?.parts[0]?.anchor).toEqual({
      kind: "after",
      blockId: "titled-end-heading",
    });
    endRelease.open();
    await ended(1);
    expect(drafts.some((e) => e.kind === "landing" && e.mindId === endMind.id)).toBe(true);
    // Verify landing actually placed the new paragraph right after the heading (above the empty line).
    const landedEnd = readMind(endClient);
    expect(landedEnd.child(0).textContent).toBe("Q4 Plan");
    expect(landedEnd.child(1).textContent).toBe("First body line.");

    const bareMind = await core.createMind({ folderId: harbourId, title: "Q4 Notes" });
    const bareClient = await connectToMind(core, bareMind.id);
    await writeMind(bareClient, [
      {
        type: "heading",
        attrs: { id: "titled-bare-heading", level: 1 },
        content: [{ type: "text", text: "Q4 Notes" }],
      },
      note(""),
    ]);
    onTestFinished(() => bareClient.doc.destroy());

    await core.askInNote({ mindId: bareMind.id, words: "bare add" });
    await bareMid.at;
    const bareSnaps = await core.noteDrafts();
    expect(bareSnaps).toHaveLength(1);
    expect(bareSnaps[0]?.parts[0]?.anchor).toEqual({
      kind: "after",
      blockId: "titled-bare-heading",
    });
    bareRelease.open();
    await ended(2);
    const landedBare = readMind(bareClient);
    expect(landedBare.child(0).textContent).toBe("Q4 Notes");
    expect(landedBare.child(1).textContent).toBe("First body line.");
  });

  // protects=when the User edits a Note while a streamed draft is on screen in a way that will make the writing be refused (stale version or non-empty first write), the draft clears immediately at the User's edit rather than staying until landing fails, while editing an unrelated Note leaves the draft intact (#4392, #4505); fails_when=the invalidated draft stays active in core.noteDrafts() after the User's edit or resurrects on later deltas
  it("clears an active draft immediately when the User edits the Note in a way that invalidates it", async () => {
    const versionedMid = gate();
    const versionedAfterEdit = gate();
    const versionedRelease = gate();
    const emptyMid = gate();
    const emptyAfterEdit = gate();
    const emptyRelease = gate();
    const run = scriptedRunner(async (agent, request) => {
      const targetMindId = mindIdOf(request);
      if (request.prompt.includes("versionless edit race")) {
        request.progress?.({
          kind: "draft",
          callId: "empty-edit-race",
          mindId: targetMindId,
          changes: [{ index: 0, paragraph: "¶0+", textDelta: "Draft into empty note." }],
        });
        emptyMid.reached();
        await emptyAfterEdit.shut;
        request.progress?.({
          kind: "draft",
          callId: "empty-edit-race",
          mindId: targetMindId,
          changes: [{ index: 0, textDelta: " More words after edit." }],
        });
        await emptyRelease.shut;
        return { kind: "finished", reply: "Done." };
      }
      const read = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: targetMindId, named: true },
        }),
      );
      request.progress?.({
        kind: "draft",
        callId: "versioned-edit-race",
        mindId: targetMindId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Rewritten opening." }],
      });
      versionedMid.reached();
      await versionedAfterEdit.shut;
      request.progress?.({
        kind: "draft",
        callId: "versioned-edit-race",
        mindId: targetMindId,
        version: read.version,
        changes: [{ index: 0, textDelta: " Extra words after user edit." }],
      });
      await versionedRelease.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, harbourId, mindId, mindClient, drafts, ended } = await setupEnv(run);
    const otherMind = await core.createMind({ folderId: harbourId, title: "Unrelated note" });
    const otherClient = await connectToMind(core, otherMind.id);
    await writeMind(otherClient, [note("Other text.")]);
    onTestFinished(() => otherClient.doc.destroy());

    // 1. Versioned draft: editing an unrelated Note keeps it; editing this Note clears it immediately.
    await core.askInNote({ mindId, words: "rewrite paragraph 1" });
    await versionedMid.at;
    expect(await core.noteDrafts()).toHaveLength(1);

    await writeMind(otherClient, [note("Other text edited.")]);
    expect(await core.noteDrafts()).toHaveLength(1);

    await writeMind(mindClient, [note("User edited opening paragraph.")]);
    expect(await core.noteDrafts()).toEqual([]);
    expect(
      drafts.some((e) => e.kind === "clear" && e.draftId.endsWith(":versioned-edit-race")),
    ).toBe(true);

    // Later delta for the invalidated call must not resurrect the cleared draft.
    versionedAfterEdit.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await core.noteDrafts()).toEqual([]);
    versionedRelease.open();
    await ended(1);

    // 2. Versionless empty-Note draft: typing into the empty Note clears the draft immediately.
    const emptyMind = await core.createMind({ folderId: harbourId });
    const emptyClient = await connectToMind(core, emptyMind.id);
    await writeMind(emptyClient, [note("")]);
    onTestFinished(() => emptyClient.doc.destroy());

    await core.askInNote({ mindId: emptyMind.id, words: "versionless edit race" });
    await emptyMid.at;
    expect(await core.noteDrafts()).toHaveLength(1);

    await writeMind(emptyClient, [note("User started writing first.")]);
    expect(await core.noteDrafts()).toEqual([]);
    expect(drafts.some((e) => e.kind === "clear" && e.draftId.endsWith(":empty-edit-race"))).toBe(
      true,
    );

    emptyAfterEdit.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await core.noteDrafts()).toEqual([]);
    emptyRelease.open();
    await ended(2);
  });
});
