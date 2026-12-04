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
import { describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import type {
  AgentLaunch,
  NoteDraftEvent,
  NoteRequestStart,
  NoteTurnEvent,
} from "../../src/core/api";
import { createOwnAi } from "../../src/main/ownAi";
import { buildAgentShim, connectModernAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";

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
    expect(midDocx.data.byteLength).toBeGreaterThan(0);
    expect(new TextDecoder().decode(midDocx.data)).not.toContain("SECRET_UNLANDED_DRAFT_TEXT");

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

  // protects=real createOwnAi Claude Code input_json_delta stream decodes mid-word, escapes, UTF-16 surrogates, and a 100,000-character write in under 100 ms of main-process CPU without holding raw JSON (#4046); fails_when=escapes/surrogates break across chunks or 100,000 chars exceeds 100 ms
  it("streams escapes, surrogates, and 100,000 characters through createOwnAi within the 100 ms main-process bar (Cases 2, 16)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "own-ai-draft-100k-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const bin = join(dir, "bin");
    const conversations = join(dir, "conv");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(bin, { recursive: true });
    mkdirSync(conversations, { recursive: true });

    const payload100k = `Quote \\"hello\\"\\nLine 2 \\u00e9 \\uD83D\\uDE00 ${"abcdefghij ".repeat(9090)}`;
    const jsonPayload = JSON.stringify({
      mindId: "mind-100k",
      version: "v1",
      changes: [{ paragraph: "¶0+", text: JSON.parse(`"${payload100k}"`) as string }],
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
    let draftCpuMs = 0;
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
          const t0 = performance.now();
          for (const ch of step.changes) {
            if (ch.textDelta) received += ch.textDelta;
          }
          draftCpuMs += performance.now() - t0;
        }
      },
      signal: new AbortController().signal,
    });
    expect(end).toEqual({ kind: "finished", reply: "Done." });
    expect(received.startsWith('Quote "hello"\nLine 2 é 😀 ')).toBe(true);
    expect(received.length).toBeGreaterThan(100_000);
    expect(draftCpuMs).toBeLessThan(100);
  });

  // protects=propose_changes lists version before changes in its schema, and rewrites/removals wait until version arrives so stale numbering never hides or rewrites the wrong paragraph while end/empty-note adds draw at once (#4046); fails_when=changes precedes version in schema, a rewrite/removal draws against shifted current numbering before version arrives, or end/empty adds are needlessly held
  it("puts version before changes in schema, holds rewrites and removals until version arrives, and allows end/empty adds immediately", async () => {
    const readDone = gate();
    const insertedB = gate();
    const rewriteHeld = gate();
    const sendVersion = gate();
    const versionSent = gate();
    const endAddReady = gate();
    const emptyAddReady = gate();
    const finishAll = gate();
    let emptyMindId = "";
    let schemaKeys: string[] = [];

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const listed = await agent.listTools();
      const proposeTool = listed.tools.find((t) => t.name === "propose_changes");
      const props = (proposeTool?.inputSchema as { properties?: Record<string, unknown> })
        ?.properties;
      schemaKeys = Object.keys(props ?? {});

      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );
      readDone.reached();
      await insertedB.shut;

      // Stream rewrite of ¶1 and removal of ¶2 WITHOUT version yet: must be held so B is NOT hidden!
      request.progress?.({
        kind: "draft",
        callId: "c-late-ver",
        mindId: targetId,
        changes: [
          { index: 0, paragraph: "¶1", textDelta: "Rewritten A." },
          { index: 1, paragraph: "¶2", remove: true },
        ],
      });
      rewriteHeld.reached();
      await sendVersion.shut;

      // Now deliver the older version in a version-only update: ¶1 must anchor to A (not B!).
      request.progress?.({
        kind: "draft",
        callId: "c-late-ver",
        mindId: targetId,
        version: read.version,
        changes: [],
      });
      versionSent.reached();
      await endAddReady.shut;

      // End add (¶end+) on a non-empty Note without version draws immediately.
      request.progress?.({
        kind: "draft",
        callId: "c-end-add",
        mindId: targetId,
        changes: [{ index: 0, paragraph: "¶end+", textDelta: "Immediate end add." }],
      });
      // Empty Note add (¶0+) without version draws immediately.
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

    const { core, mindId, harbourId, mindClient, drafts, ended } = await setupEnv(run);
    const emptyMind = await core.createMind({ title: "Blank note", folderId: harbourId });
    emptyMindId = emptyMind.id;
    const blockAId = String(readMind(mindClient).child(0).attrs.id ?? "");
    const blockSecondId = String(readMind(mindClient).child(1).attrs.id ?? "");
    expect(blockAId).toBeTruthy();

    await core.askInNote({ mindId, words: "rewrite paragraph 1" });
    await readDone.at;

    // Schema lists version before changes so models emit version first.
    expect(schemaKeys.indexOf("version")).toBeGreaterThanOrEqual(0);
    expect(schemaKeys.indexOf("changes")).toBeGreaterThan(schemaKeys.indexOf("version"));

    // Insert paragraph B before A so current ¶1 = B and ¶2 = A.
    editMind(mindClient, (blocks) => [note("Inserted B before A."), ...blocks]);
    const blockBId = String(readMind(mindClient).child(0).attrs.id ?? "");
    expect(blockBId).not.toBe(blockAId);
    insertedB.open();

    await rewriteHeld.at;
    // Before version arrives, NOTHING may be drawn or anchored to B!
    expect(await core.noteDrafts()).toEqual([]);
    expect(drafts.filter((e) => e.kind === "delta" && e.mindId === mindId)).toEqual([]);
    sendVersion.open();

    await versionSent.at;
    // Once old version arrives, ¶1 anchors to A (not B) and ¶2 anchors to original second paragraph.
    const snaps = await core.noteDrafts();
    expect(snaps).toHaveLength(1);
    expect(snaps[0]?.parts[0]?.anchor).toEqual({ kind: "replace", blockId: blockAId });
    expect(snaps[0]?.parts[0]?.text).toBe("Rewritten A.");
    expect(snaps[0]?.parts[1]?.anchor).toEqual({ kind: "replace", blockId: blockSecondId });
    expect(snaps[0]?.parts[1]?.remove).toBe(true);

    endAddReady.open();
    await emptyAddReady.at;
    const allSnaps = await core.noteDrafts();
    expect(
      allSnaps.some(
        (s) =>
          s.mindId === mindId &&
          s.parts.some((p) => p.anchor.kind === "end" && p.text === "Immediate end add."),
      ),
    ).toBe(true);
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
    const emptyMind = await core.createMind({ title: "Empty target", folderId: harbourId });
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

  // protects=landing or failing one of two parallel propose_changes calls on the same Note resolves only that call's draft while leaving the sibling call streaming intact (#4046); fails_when=landing or failing call A emits landing/clear for call B or drops call B's subsequent deltas
  it("matches landing and failure to the originating parallel call without clearing sibling drafts", async () => {
    const bothActive = gate();
    const proceedLandA = gate();
    const afterALand = gate();
    const proceedBContinue = gate();
    const afterBContinue = gate();
    const proceedFail = gate();
    const afterFail = gate();
    const finishRun = gate();

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );

      // Concurrently stream call-a (¶1) and call-b (¶2) on the same Note.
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

      // Land call-a while call-b is still streaming!
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: read.version,
          changes: [{ paragraph: "¶1", text: "Updated opening from A." }],
        },
      });
      afterALand.reached();
      await proceedBContinue.shut;

      // call-b continues streaming without re-announcing paragraph.
      request.progress?.({
        kind: "draft",
        callId: "call-b",
        mindId: targetId,
        changes: [{ index: 0, textDelta: " and part two." }],
      });
      afterBContinue.reached();
      await proceedFail.shut;

      // Parallel call-fail streams and gets refused (stale version) while call-b is still active!
      request.progress?.({
        kind: "draft",
        callId: "call-fail",
        mindId: targetId,
        version: "stale-version",
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Will fail." }],
      });
      const failed = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: "stale-version",
          changes: [{ paragraph: "¶3", text: "Will fail." }],
        },
      })) as { isError?: boolean };
      expect(failed.isError).toBe(true);
      afterFail.reached();

      await finishRun.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, drafts, ended } = await setupEnv(run);
    await core.askInNote({ mindId, words: "make parallel edits" });

    await bothActive.at;
    expect(await core.noteDrafts()).toHaveLength(2);
    proceedLandA.open();

    await afterALand.at;
    const landingEvents = drafts.filter((e) => e.kind === "landing");
    expect(landingEvents).toHaveLength(1);
    expect(landingEvents[0]?.draftId.endsWith(":call-a")).toBe(true);
    const remainingAfterA = await core.noteDrafts();
    expect(remainingAfterA).toHaveLength(1);
    expect(remainingAfterA[0]?.draftId.endsWith(":call-b")).toBe(true);
    proceedBContinue.open();

    await afterBContinue.at;
    const afterBSnaps = await core.noteDrafts();
    expect(afterBSnaps).toHaveLength(1);
    expect(afterBSnaps[0]?.parts[0]?.text).toBe("Part one from B and part two.");
    proceedFail.open();

    await afterFail.at;
    const clearEvents = drafts.filter((e) => e.kind === "clear");
    expect(clearEvents).toHaveLength(1);
    expect(clearEvents[0]?.draftId.endsWith(":call-fail")).toBe(true);
    const remainingAfterFail = await core.noteDrafts();
    expect(remainingAfterFail).toHaveLength(1);
    expect(remainingAfterFail[0]?.draftId.endsWith(":call-b")).toBe(true);

    finishRun.open();
    await ended(1);
  });

  // protects=when two parallel calls carry identical content and no call ID, completion is not a tie-breaker and neither landing nor failure guesses between them: all matching drafts are cleared with no landing swap so none is left over across both completion orders and both landing orders, while distinct sibling drafts stay intact (#4046); fails_when=a completed matching draft is picked alone for landing or clearing while its identical active sibling stays behind
  it("clears all ambiguous identical parallel drafts with no landing swap across completion and landing orders", async () => {
    const scenarios = [
      { order: ["call-a", "call-b"] as const, complete: ["call-a", "call-b"] as const },
      { order: ["call-b", "call-a"] as const, complete: ["call-a", "call-b"] as const },
      { order: ["call-a", "call-b"] as const, complete: ["call-a"] as const },
      { order: ["call-a", "call-b"] as const, complete: ["call-b"] as const },
      { order: ["call-b", "call-a"] as const, complete: ["call-a"] as const },
      { order: ["call-b", "call-a"] as const, complete: ["call-b"] as const },
    ];
    for (const { order, complete } of scenarios) {
      const completedSet = new Set<string>(complete);
      const allActive = gate();
      const proceedLand = gate();
      const afterLand = gate();
      const proceedFailPair = gate();
      const afterFailPair = gate();
      const finishRun = gate();

      const run = scriptedRunner(async (agent, request) => {
        const targetId = mindIdOf(request);
        const read = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
        );

        // Two parallel calls with identical version and content, plus a distinct sibling.
        for (const callId of order) {
          request.progress?.({
            kind: "draft",
            callId,
            mindId: targetId,
            version: read.version,
            changes: [{ index: 0, paragraph: "¶1", textDelta: "Identical replacement." }],
          });
          if (completedSet.has(callId)) {
            request.progress?.({
              kind: "tool",
              name: "propose_changes",
              input: { mindId: targetId },
              callId,
            });
          }
        }
        request.progress?.({
          kind: "draft",
          callId: "call-distinct",
          mindId: targetId,
          version: read.version,
          changes: [{ index: 0, paragraph: "¶2", textDelta: "Unrelated sibling still writing" }],
        });
        allActive.reached();
        await proceedLand.shut;

        // Land without a call ID: ambiguous between the two identical drafts -> clear both, no landing swap!
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            version: read.version,
            changes: [{ paragraph: "¶1", text: "Identical replacement." }],
          },
        });
        afterLand.reached();
        await proceedFailPair.shut;

        // Repeat with two identical failing calls (stale version) -> both cleared, distinct sibling untouched!
        for (const callId of order) {
          const failId = `${callId}-fail`;
          request.progress?.({
            kind: "draft",
            callId: failId,
            mindId: targetId,
            version: "stale-v",
            changes: [{ index: 0, paragraph: "¶3", textDelta: "Identical failing text." }],
          });
          if (completedSet.has(callId)) {
            request.progress?.({
              kind: "tool",
              name: "propose_changes",
              input: { mindId: targetId },
              callId: failId,
            });
          }
        }
        const refused = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetId,
            version: "stale-v",
            changes: [{ paragraph: "¶3", text: "Identical failing text." }],
          },
        })) as { isError?: boolean };
        expect(refused.isError).toBe(true);
        afterFailPair.reached();

        await finishRun.shut;
        return { kind: "finished", reply: "Done." };
      });

      const { core, mindId, drafts, ended } = await setupEnv(run);
      await core.askInNote({ mindId, words: "run ambiguous parallel calls" });

      await allActive.at;
      expect(await core.noteDrafts()).toHaveLength(3);
      proceedLand.open();

      await afterLand.at;
      // Zero landing events for ambiguous match; BOTH identical drafts cleared; distinct sibling stays!
      expect(drafts.filter((e) => e.kind === "landing")).toEqual([]);
      const clearedAfterLand = drafts.filter((e) => e.kind === "clear").map((e) => e.draftId);
      expect(clearedAfterLand).toHaveLength(2);
      expect(clearedAfterLand.some((id) => id.endsWith(":call-a"))).toBe(true);
      expect(clearedAfterLand.some((id) => id.endsWith(":call-b"))).toBe(true);
      const remaining = await core.noteDrafts();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.draftId.endsWith(":call-distinct")).toBe(true);
      proceedFailPair.open();

      await afterFailPair.at;
      const clearedAfterFail = drafts.filter((e) => e.kind === "clear").map((e) => e.draftId);
      expect(clearedAfterFail).toHaveLength(4);
      expect(clearedAfterFail.some((id) => id.endsWith(":call-a-fail"))).toBe(true);
      expect(clearedAfterFail.some((id) => id.endsWith(":call-b-fail"))).toBe(true);
      const remainingAfterFail = await core.noteDrafts();
      expect(remainingAfterFail).toHaveLength(1);
      expect(remainingAfterFail[0]?.draftId.endsWith(":call-distinct")).toBe(true);

      finishRun.open();
      await ended(1);
    }
  });

  // protects=two unfinished parallel streams on the same paragraph holding partial text are both cleared with no landing swap when a landing or failure arrives without a call ID and longer final text, while distinct-paragraph siblings stay active (#4046); fails_when=completion gates the same-paragraph fallback and leaves both partial drafts stranded on screen
  it("clears both unfinished same-paragraph partial drafts on landing and failure without a call ID", async () => {
    const allActive = gate();
    const proceedLand = gate();
    const afterLand = gate();
    const proceedFail = gate();
    const afterFail = gate();
    const finishRun = gate();

    const run = scriptedRunner(async (agent, request) => {
      const targetId = mindIdOf(request);
      const read = structured<{ version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: targetId, named: true } }),
      );

      // Two UNFINISHED streams for ¶1 holding partial text (neither marked completed), plus distinct ¶2.
      request.progress?.({
        kind: "draft",
        callId: "partial-a",
        mindId: targetId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Partial A" }],
      });
      request.progress?.({
        kind: "draft",
        callId: "partial-b",
        mindId: targetId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶1", textDelta: "Partial B" }],
      });
      request.progress?.({
        kind: "draft",
        callId: "other-para",
        mindId: targetId,
        version: read.version,
        changes: [{ index: 0, paragraph: "¶2", textDelta: "Other paragraph still streaming" }],
      });
      allActive.reached();
      await proceedLand.shut;

      // Landing arrives without a call ID and final text longer than either partial draft.
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: read.version,
          changes: [{ paragraph: "¶1", text: "Partial A finished with much longer final text." }],
        },
      });
      afterLand.reached();
      await proceedFail.shut;

      // Two UNFINISHED streams for ¶3 holding partial text, then failure without call ID and longer text.
      request.progress?.({
        kind: "draft",
        callId: "fail-partial-a",
        mindId: targetId,
        version: "stale-v",
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Partial fail A" }],
      });
      request.progress?.({
        kind: "draft",
        callId: "fail-partial-b",
        mindId: targetId,
        version: "stale-v",
        changes: [{ index: 0, paragraph: "¶3", textDelta: "Partial fail B" }],
      });
      const refused = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: targetId,
          version: "stale-v",
          changes: [{ paragraph: "¶3", text: "Partial fail A finished with much longer text." }],
        },
      })) as { isError?: boolean };
      expect(refused.isError).toBe(true);
      afterFail.reached();

      await finishRun.shut;
      return { kind: "finished", reply: "Done." };
    });

    const { core, mindId, drafts, ended } = await setupEnv(run);
    await core.askInNote({ mindId, words: "run unfinished parallel streams" });

    await allActive.at;
    expect(await core.noteDrafts()).toHaveLength(3);
    proceedLand.open();

    await afterLand.at;
    expect(drafts.filter((e) => e.kind === "landing")).toEqual([]);
    const clearedOnLand = drafts.filter((e) => e.kind === "clear").map((e) => e.draftId);
    expect(clearedOnLand).toHaveLength(2);
    expect(clearedOnLand.some((id) => id.endsWith(":partial-a"))).toBe(true);
    expect(clearedOnLand.some((id) => id.endsWith(":partial-b"))).toBe(true);
    const leftAfterLand = await core.noteDrafts();
    expect(leftAfterLand).toHaveLength(1);
    expect(leftAfterLand[0]?.draftId.endsWith(":other-para")).toBe(true);
    proceedFail.open();

    await afterFail.at;
    const clearedOnFail = drafts.filter((e) => e.kind === "clear").map((e) => e.draftId);
    expect(clearedOnFail).toHaveLength(4);
    expect(clearedOnFail.some((id) => id.endsWith(":fail-partial-a"))).toBe(true);
    expect(clearedOnFail.some((id) => id.endsWith(":fail-partial-b"))).toBe(true);
    const leftAfterFail = await core.noteDrafts();
    expect(leftAfterFail).toHaveLength(1);
    expect(leftAfterFail[0]?.draftId.endsWith(":other-para")).toBe(true);

    finishRun.open();
    await ended(1);
  });

  // protects=ending a run by finishing, Stop, failure result, or thrown error clears every remaining draft of that conversation whatever matched (#4046); fails_when=an unmatched or abandoned draft survives the end of a run
  it("clears every remaining draft of a conversation when the run finishes, stops, or errors", async () => {
    for (const outcome of ["finished", "stop", "failed", "thrown"] as const) {
      const streamed = gate();
      const release = gate();
      const run = scriptedRunner(async (_agent, request) => {
        const targetId = mindIdOf(request);
        request.progress?.({
          kind: "draft",
          callId: `unmatched-1-${outcome}`,
          mindId: targetId,
          changes: [{ index: 0, paragraph: "¶end+", textDelta: "Unlanded draft one." }],
        });
        request.progress?.({
          kind: "draft",
          callId: `unmatched-2-${outcome}`,
          mindId: targetId,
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
});
