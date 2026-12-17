import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import {
  isReadOnlyListCommand,
  isReadOnlySearchCommand,
} from "../../src/main/codexReadOnlyCommand";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createOwnAi } from "../../src/main/ownAi";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { scriptedModels } from "../helpers/models";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "", CODEX_HOME: "" }));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

/** Minimal Codex app-server stand-in driven by a per-turn JSON script file. */
const SCRIPTED_CODEX = `
import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { createInterface } from "node:readline";

const scriptFile = process.env.SCRIPTED_CODEX_PLAN;
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("codex-cli 0.170.0"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") { console.log("Logged in"); process.exit(0); }
if (args[0] !== "app-server") { process.exit(0); }

const say = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const notify = (method, params) => say({ method, params });
const waiting = new Map();
let nextReq = 1;
const ask = (method, params) => new Promise((resolve) => {
  const id = nextReq++;
  waiting.set(id, resolve);
  say({ id, method, params });
});

let threadId = "th-1";
let cwd = process.cwd();
let turnSeq = 0;

const lines = createInterface({ input: process.stdin });
lines.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === undefined) {
    const resolve = waiting.get(msg.id);
    waiting.delete(msg.id);
    resolve?.(msg.result ?? {});
    return;
  }
  const answer = (result) => say({ id: msg.id, result });
  const { params = {} } = msg;
  if (msg.method === "initialize") {
    answer({ userAgent: "fake/0.170.0", codexHome: process.env.CODEX_HOME ?? "" });
    return;
  }
  if (msg.method === "initialized") return;
  if (msg.method === "thread/start" || msg.method === "thread/resume") {
    threadId = params.threadId ?? "th-1";
    cwd = params.cwd ?? cwd;
    answer({
      thread: { id: threadId },
      model: "gpt-6.2-sol",
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandbox: { type: "readOnly", networkAccess: false },
      instructionSources: [],
    });
    return;
  }
  if (msg.method === "thread/memoryMode/set") { answer({}); return; }
  if (msg.method === "thread/read") { answer({ thread: { id: params.threadId, cwd } }); return; }
  if (msg.method === "thread/delete") { answer({}); return; }
  if (msg.method === "turn/start") {
    const turnId = "turn-" + (++turnSeq);
    answer({ turn: { id: turnId, status: "inProgress", items: [] } });
    notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress", items: [] } });
    const plan = JSON.parse(readFileSync(scriptFile, "utf8"));
    for (const link of plan.symlinks ?? []) {
      rmSync(link.at, { force: true });
      symlinkSync(link.target, link.at);
    }
    for (const step of plan.items ?? []) {
      const item = {
        type: "commandExecution",
        id: step.id,
        command: step.command,
        cwd: step.cwd ?? cwd,
        status: "inProgress",
        ...(step.commandActions !== undefined && { commandActions: step.commandActions }),
      };
      let status = step.status ?? "completed";
      let exitCode = step.exitCode ?? 0;
      const runApproval = async () => {
        const res = await ask("item/commandExecution/requestApproval", {
          threadId,
          turnId,
          itemId: step.id,
          command: step.command,
          cwd: step.cwd ?? cwd,
          availableDecisions: ["accept", "decline"],
        });
        if (res.decision !== "accept") {
          status = "declined";
          exitCode = 1;
        }
      };
      if (step.approval && step.approvalBeforeStart) await runApproval();
      notify("item/started", { threadId, turnId, item });
      if (step.approval && !step.approvalBeforeStart) await runApproval();
      notify("item/completed", {
        threadId,
        turnId,
        item: {
          ...item,
          status,
          exitCode,
          aggregatedOutput: step.output ?? "",
        },
      });
    }
    const reply = plan.reply ?? "Done.";
    notify("item/started", { threadId, turnId, item: { type: "agentMessage", id: "msg-" + turnSeq, text: "" } });
    notify("item/completed", { threadId, turnId, item: { type: "agentMessage", id: "msg-" + turnSeq, text: reply } });
    notify("turn/completed", { threadId, turn: { id: turnId, status: "completed", items: [] } });
    return;
  }
  answer({});
});
`;

interface CodexPlanItem {
  id: string;
  command: string;
  cwd?: string;
  commandActions?: Record<string, unknown>[];
  output?: string;
  approval?: boolean;
  approvalBeforeStart?: boolean;
  status?: string;
  exitCode?: number;
}

const workSteps = (event: NoteTurnEvent) =>
  (event.steps ?? []).filter((step) => step.kind !== "said");

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error("Expected started or sent turn");
  }
  const { turnId } = start;
  const done = () =>
    events.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

describe("Codex commandActions file reads, searches, listings, and safety on the files path (#4392)", () => {
  let tmp: string;
  let scriptPath: string;
  let planFile: string;
  let bin: string;

  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  beforeEach(async () => {
    tmp = await realpath(await mkdtemp(join(tmpdir(), "codex-files-")));
    bin = join(tmp, "bin");
    scriptPath = join(tmp, "scriptedCodex.mjs");
    planFile = join(tmp, "plan.json");
    await mkdir(bin, { recursive: true });
    await mkdir(join(tmp, "home"), { recursive: true });
    await writeFile(scriptPath, SCRIPTED_CODEX);
    await writeFile(join(bin, "codex"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "codex"), 0o755);
    if (process.platform === "win32") await writeFile(join(bin, "codex.cmd"), "@exit /b 0\r\n");
    shell.PATH = bin;
    shell.HOME = join(tmp, "home");
    shell.CODEX_HOME = join(tmp, "codex-home");
    launch.mockImplementation(
      async (
        _command: string,
        args: string[],
        options: { cwd?: string; env?: Record<string, string> },
      ) => {
        const child = spawnNode(process.execPath, [scriptPath, ...args], {
          cwd: options.cwd,
          env: {
            ...process.env,
            ...options.env,
            SCRIPTED_CODEX_PLAN: planFile,
          },
          detached: process.platform !== "win32",
          stdio: "pipe",
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        return child;
      },
    );
  });

  afterEach(async () => {
    launch.mockReset();
    await rm(tmp, { recursive: true, force: true });
  });

  async function startCodexCore(conversationFiles: boolean) {
    const dataDir = await createTempDataFolder();
    const conversationsDir = join(dataDir, "conversations");
    const ownAi = createOwnAi({
      command: null,
      codexCommand: "codex",
      opencodeCommand: null,
      conversations: conversationsDir,
      acpScratchRoot: dataDir,
    });
    const folderFor = (key: string) =>
      ownAi.folder ? ownAi.folder(key) : Promise.resolve(join(conversationsDir, key));
    const store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => conversationsDir,
      stateFile: join(dataDir, "conversation-files-dirs.json"),
    });
    const core = startCore(dataDir, {
      agents: await agentsAdapter(dataDir),
      createChatModel: scriptedModels(checkingModel({}, [])).createChatModel,
      ownAi,
      conversationFiles,
      ...(conversationFiles && { conversationFilesStore: store }),
    });
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const sources = await createSourceFolder();
    const [alpha, beta] = await addAndProcess(core, [
      await writeSourceFile(sources, "Alpha.md", "Alpha berth depth is 11.4 metres.\nLine two.\n"),
      await writeSourceFile(sources, "Beta.md", "Beta quay crane capacity is 45 tonnes.\n"),
    ]);
    if (!alpha || !beta) throw new Error("Expected Alpha and Beta Documents");
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(alpha.id, folder.id);
    await core.assignDocumentGroup(beta.id, folder.id);
    const mind = await core.createMind({ title: "Harbour Note", folderId: folder.id });
    const setPlan = (
      items: CodexPlanItem[],
      reply = "Done.",
      symlinks?: { target: string; at: string }[],
    ) => writeFile(planFile, JSON.stringify({ items, reply, ...(symlinks && { symlinks }) }));
    return { core, events, pairing, alpha, beta, folder, mind, conversationsDir, setPlan };
  }

  it("maps single read, two reads in one command, ranged read, search, and directory listing identically to Claude Code and OpenCode", async () => {
    const env = await startCodexCore(true);
    try {
      // 1. Single read of a laid-out Document.
      await env.setPlan([
        {
          id: "exec-1",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
          output: "Alpha berth depth is 11.4 metres.",
        },
      ]);
      const s1 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Read Alpha",
      });
      const e1 = await waitTurnEnded(env.core, s1, env.events);
      expect(e1.state).toBe("landed");
      expect(workSteps(e1)).toEqual([
        expect.objectContaining({
          kind: "call",
          tool: "read_passages",
          summary: "Alpha",
          documentId: env.alpha.id,
        }),
      ]);
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 0,
        untouched: 1,
      });
      expect(e1.reading?.documents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "Alpha", state: "read" }),
          expect.objectContaining({ name: "Beta", state: "untouched" }),
        ]),
      );
      const act1 = await env.core.listAgentActivity(env.pairing.id);
      expect(act1.some((row) => row.documentIds?.includes(env.alpha.id))).toBe(true);

      // 2. Two reads in one command become two Document read steps, both recorded as read.
      await env.setPlan([
        {
          id: "exec-2",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt library/Harbour/Beta.txt'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt library/Harbour/Beta.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt library/Harbour/Beta.txt",
              name: "Beta.txt",
              path: "library/Harbour/Beta.txt",
            },
          ],
        },
      ]);
      const s2 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Read both Alpha and Beta",
      });
      const e2 = await waitTurnEnded(env.core, s2, env.events);
      expect(e2.state).toBe("landed");
      expect(workSteps(e2)).toEqual([
        expect.objectContaining({
          kind: "call",
          tool: "read_passages",
          summary: "Alpha",
          documentId: env.alpha.id,
        }),
        expect.objectContaining({
          kind: "call",
          tool: "read_passages",
          summary: "Beta",
          documentId: env.beta.id,
        }),
      ]);
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 2,
        partial: 0,
        untouched: 0,
      });

      // 3. Read with a line range: Codex's CommandAction has no range field (only { type, command,
      // name, path }), so it maps to the Document read step and records as read by the same rule as
      // Claude Code and OpenCode.
      await env.setPlan([
        {
          id: "exec-3",
          command: "/bin/zsh -lc \"sed -n '1,1p' library/Harbour/Alpha.txt\"",
          commandActions: [
            {
              type: "read",
              command: "sed -n '1,1p' library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
      ]);
      const s3 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Read line 1 of Alpha",
      });
      const e3 = await waitTurnEnded(env.core, s3, env.events);
      expect(e3.state).toBe("landed");
      expect(workSteps(e3)).toEqual([
        expect.objectContaining({
          kind: "call",
          tool: "read_passages",
          summary: "Alpha",
          documentId: env.alpha.id,
        }),
      ]);
      expect(e3.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 0,
        untouched: 1,
      });

      // 4. Search and directory listing in the laid-out folder match Claude Code / OpenCode steps
      // and keep reading coverage known (not "unknown").
      await env.setPlan([
        {
          id: "exec-4a",
          command: "/bin/zsh -lc 'ls library/Harbour'",
          commandActions: [
            { type: "listFiles", command: "ls library/Harbour", path: "library/Harbour" },
          ],
        },
        {
          id: "exec-4b",
          command: "/bin/zsh -lc 'rg berth library/Harbour'",
          commandActions: [
            {
              type: "search",
              command: "rg berth library/Harbour",
              query: "berth",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-4c",
          command: "/bin/zsh -lc 'cat library/INDEX.txt'",
          commandActions: [
            {
              type: "read",
              command: "cat library/INDEX.txt",
              name: "INDEX.txt",
              path: CONVERSATION_INDEX_REL,
            },
          ],
        },
        {
          id: "exec-4d",
          command: "/bin/zsh -lc 'cat library/Harbour/Beta.txt'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Beta.txt",
              name: "Beta.txt",
              path: "library/Harbour/Beta.txt",
            },
          ],
        },
      ]);
      const s4 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Search and list then read Beta",
      });
      const e4 = await waitTurnEnded(env.core, s4, env.events);
      expect(e4.state).toBe("landed");
      expect(workSteps(e4)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "list",
            value: "library/Harbour",
            inFolder: true,
            command: "ls library/Harbour",
            library: { kind: "folder", name: "Harbour" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour berth",
            inFolder: true,
            command: "rg berth library/Harbour",
            library: { kind: "documents", query: "berth" },
          }),
        }),
        expect.objectContaining({ kind: "libraryIndex" }),
        expect.objectContaining({
          kind: "call",
          tool: "read_passages",
          summary: "Beta",
          documentId: env.beta.id,
        }),
      ]);
      expect(e4.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 0,
        untouched: 1,
      });
    } finally {
      await env.core.close();
    }
  });

  it("keeps mixed commands, unknown actions, pipelines, redirections, file-target ls, outside/symlink/traversal paths, and ask cards safe", async () => {
    const env = await startCodexCore(true);
    try {
      const outsideDir = await createSourceFolder();
      const outsideFile = await writeSourceFile(outsideDir, "outside.txt", "Private user file.");

      // Seed a conversation so we know its real folder and can place symlinks + a sibling conversation.
      await env.setPlan([]);
      const seed = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Seed",
      });
      const seedEnd = await waitTurnEnded(env.core, seed, env.events);
      const convId = seedEnd.conversationId;
      const convFolder = join(env.conversationsDir, convId);
      const indexText = await readFile(join(convFolder, CONVERSATION_INDEX_REL), "utf8");
      expect(indexText).toContain("library/Harbour/Alpha.txt");

      // Non-library file in this conversation folder plus a sibling conversation's copy.
      await writeFile(join(convFolder, "scratch.txt"), "Not a Library copy.");
      const otherConvDir = join(env.conversationsDir, "other-conv", "library", "Harbour");
      await mkdir(otherConvDir, { recursive: true });
      await writeFile(join(otherConvDir, "Alpha.txt"), "Other conversation copy.");

      // 1. Mixed actions stay a command step (never count Alpha as read).
      await env.setPlan([
        {
          id: "exec-mix",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt && rg berth library/Harbour'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
            {
              type: "search",
              command: "rg berth library/Harbour",
              query: "berth",
              path: "library/Harbour",
            },
          ],
        },
      ]);
      const mixStart = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Mixed command",
      });
      const mixEnd = await waitTurnEnded(env.core, mixStart, env.events);
      expect(workSteps(mixEnd)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "command",
            value: "cat library/Harbour/Alpha.txt && rg berth library/Harbour",
          }),
        }),
      ]);
      expect(mixEnd.reading?.kind).toBe("unknown");

      // 2. Unparsed unknown action, pipeline whose output is not the file, output redirection, and
      // ls on a single file all stay command steps and never count Alpha as read.
      await env.setPlan([
        {
          id: "exec-unk",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt && echo ok'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
            { type: "unknown", command: "echo ok" },
          ],
        },
        {
          id: "exec-pipe",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt | wc -l'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
        {
          id: "exec-redir",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt > out.txt'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
        {
          id: "exec-ls-file",
          command: "/bin/zsh -lc 'ls library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "listFiles",
              command: "ls library/Harbour/Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
      ]);
      const pipeStart = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Pipelines and unknown",
      });
      const pipeEnd = await waitTurnEnded(env.core, pipeStart, env.events);
      expect(workSteps(pipeEnd).every((s) => s.kind === "own" && s.action.kind === "command")).toBe(
        true,
      );
      expect(pipeEnd.reading?.kind).toBe("unknown");

      // 3. Outside path, symlinks created mid-turn (escaping folder, pointing to non-library file,
      // and replacing a laid-out Document path), and .. traversal to another conversation never
      // map to a Document step or record a Document read.
      await env.setPlan(
        [
          {
            id: "exec-out",
            command: `/bin/zsh -lc 'cat "${outsideFile}"'`,
            commandActions: [
              {
                type: "read",
                command: `cat "${outsideFile}"`,
                name: "outside.txt",
                path: outsideFile,
              },
            ],
          },
          {
            id: "exec-sym-out",
            command: "/bin/zsh -lc 'cat library/Harbour/LinkOut.txt'",
            commandActions: [
              {
                type: "read",
                command: "cat library/Harbour/LinkOut.txt",
                name: "LinkOut.txt",
                path: "library/Harbour/LinkOut.txt",
              },
            ],
          },
          {
            id: "exec-sym-scratch",
            command: "/bin/zsh -lc 'cat library/Harbour/LinkScratch.txt'",
            commandActions: [
              {
                type: "read",
                command: "cat library/Harbour/LinkScratch.txt",
                name: "LinkScratch.txt",
                path: "library/Harbour/LinkScratch.txt",
              },
            ],
          },
          {
            id: "exec-sym-beta",
            command: "/bin/zsh -lc 'cat library/Harbour/Beta.txt'",
            commandActions: [
              {
                type: "read",
                command: "cat library/Harbour/Beta.txt",
                name: "Beta.txt",
                path: "library/Harbour/Beta.txt",
              },
            ],
          },
          {
            id: "exec-dotdot",
            command: "/bin/zsh -lc 'cat ../other-conv/library/Harbour/Alpha.txt'",
            commandActions: [
              {
                type: "read",
                command: "cat ../other-conv/library/Harbour/Alpha.txt",
                name: "Alpha.txt",
                path: "../other-conv/library/Harbour/Alpha.txt",
              },
            ],
          },
          {
            id: "exec-search-outside-cwd",
            command: "/bin/zsh -lc 'rg secret'",
            cwd: outsideDir,
            commandActions: [
              {
                type: "search",
                command: "rg secret",
                query: "secret",
                path: null,
              },
            ],
          },
          {
            id: "exec-ls-outside-cwd",
            command: "/bin/zsh -lc 'ls'",
            cwd: outsideDir,
            commandActions: [
              {
                type: "listFiles",
                command: "ls",
                path: null,
              },
            ],
          },
        ],
        "Done.",
        [
          { target: outsideFile, at: join(convFolder, "library", "Harbour", "LinkOut.txt") },
          {
            target: join(convFolder, "scratch.txt"),
            at: join(convFolder, "library", "Harbour", "LinkScratch.txt"),
          },
          { target: outsideFile, at: join(convFolder, "library", "Harbour", "Beta.txt") },
        ],
      );
      const outStart = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: convId,
        words: "Outside and symlinks",
      });
      const outEnd = await waitTurnEnded(env.core, outStart, env.events);
      expect(workSteps(outEnd).some((s) => s.kind === "call")).toBe(false);
      expect(workSteps(outEnd)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({ kind: "read", inFolder: false }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({ kind: "read", inFolder: false }),
        }),
        expect.objectContaining({
          kind: "own",
          action: { kind: "read", value: "scratch.txt", inFolder: true },
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({ kind: "read", inFolder: false }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({ kind: "read", inFolder: false }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({ kind: "find", inFolder: false }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({ kind: "list", inFolder: false }),
        }),
      ]);
      for (const s of workSteps(outEnd)) {
        if (s.kind === "own") expect(s.action.library).toBeUndefined();
      }
      expect(outEnd.reading?.kind).toBe("unknown");
      const act = await env.core.listAgentActivity(env.pairing.id);
      expect(
        act.some(
          (row) =>
            row.documentIds?.includes(env.alpha.id) || row.documentIds?.includes(env.beta.id),
        ),
      ).toBe(false);

      // 4. Ask card stays untouched: a command needing approval still shows the whole command;
      // declining it resets the working line from Reading "Alpha", records one denied command step
      // with no Document read, and allowing it settles into one Document read step with no
      // duplicate command step.
      const askedActions: unknown[] = [];
      let askOpened = false;
      const doingAtAsk: NoteTurnEvent["doing"][] = [];
      const doingAfterAsk: NoteTurnEvent["doing"][] = [];
      let answerWith: "deny" | "once" = "deny";
      const offAsk = env.core.on("agents.noteTurn", (event) => {
        if (event.state === "working") {
          if ((event.questions?.length ?? 0) > 0) {
            askOpened = true;
            doingAtAsk.push(event.doing);
          }
          if (askOpened) doingAfterAsk.push(event.doing);
        }
        for (const q of event.questions ?? []) {
          askedActions.push(q.action);
          void env.core.answerInNote(event.conversationId, q.id, answerWith);
        }
      });
      try {
        const approvalItem: CodexPlanItem = {
          id: "exec-ask-deny",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
          approval: true,
        };
        await env.setPlan([approvalItem]);
        const askStart = await env.core.askInNote({
          mindId: env.mind.id,
          pairingId: env.pairing.id,
          conversationId: convId,
          words: "Ask approval for read (deny)",
        });
        const askEnd = await waitTurnEnded(env.core, askStart, env.events);
        expect(askOpened).toBe(true);
        expect(doingAtAsk.length).toBeGreaterThan(0);
        expect(
          doingAfterAsk.some((doing) => doing?.kind === "call" && doing.summary === "Alpha"),
        ).toBe(false);
        expect(askedActions).toEqual([
          expect.objectContaining({
            kind: "command",
            value: "cat library/Harbour/Alpha.txt",
          }),
        ]);
        expect(workSteps(askEnd)).toEqual([
          expect.objectContaining({
            kind: "own",
            by: "deny",
            action: expect.objectContaining({
              kind: "command",
              value: "cat library/Harbour/Alpha.txt",
            }),
          }),
        ]);
        expect(askEnd.reading?.kind).toBe("unknown");
        const actAfterDeny = await env.core.listAgentActivity(env.pairing.id);
        expect(actAfterDeny.some((row) => row.documentIds?.includes(env.alpha.id))).toBe(false);

        // 4b. Ask denied BEFORE item/started, then item/started + item/completed arrive: still
        // shows the denied command (never a failed Read "Alpha") and "unknown" reading coverage.
        askedActions.length = 0;
        await env.setPlan([
          { ...approvalItem, id: "exec-ask-deny-before-start", approvalBeforeStart: true },
        ]);
        const preDenyStart = await env.core.askInNote({
          mindId: env.mind.id,
          pairingId: env.pairing.id,
          conversationId: convId,
          words: "Ask approval before item starts (deny)",
        });
        const preDenyEnd = await waitTurnEnded(env.core, preDenyStart, env.events);
        expect(workSteps(preDenyEnd)).toEqual([
          expect.objectContaining({
            kind: "own",
            by: "deny",
            action: expect.objectContaining({
              kind: "command",
              value: "cat library/Harbour/Alpha.txt",
            }),
          }),
        ]);
        expect(preDenyEnd.reading?.kind).toBe("unknown");
        const actAfterPreDeny = await env.core.listAgentActivity(env.pairing.id);
        expect(actAfterPreDeny.some((row) => row.documentIds?.includes(env.alpha.id))).toBe(false);

        askedActions.length = 0;
        answerWith = "once";
        await env.setPlan([{ ...approvalItem, id: "exec-ask-allow" }]);
        const allowStart = await env.core.askInNote({
          mindId: env.mind.id,
          pairingId: env.pairing.id,
          conversationId: convId,
          words: "Ask approval for read (allow)",
        });
        const allowEnd = await waitTurnEnded(env.core, allowStart, env.events);
        expect(askedActions).toEqual([
          expect.objectContaining({
            kind: "command",
            value: "cat library/Harbour/Alpha.txt",
          }),
        ]);
        expect(workSteps(allowEnd)).toEqual([
          expect.objectContaining({
            kind: "call",
            tool: "read_passages",
            summary: "Alpha",
            documentId: env.alpha.id,
          }),
        ]);
        expect(allowEnd.reading).toMatchObject({ total: 2, read: 1, untouched: 1 });
      } finally {
        offAsk();
      }
    } finally {
      await env.core.close();
    }
  });

  it("leaves the old path unchanged when conversationFiles is off", async () => {
    const env = await startCodexCore(false);
    try {
      await env.setPlan([
        {
          id: "exec-off-read",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
        {
          id: "exec-off-search",
          command: "/bin/zsh -lc 'rg berth library/Harbour'",
          commandActions: [
            {
              type: "search",
              command: "rg berth library/Harbour",
              query: "berth",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-off-list",
          command: "/bin/zsh -lc 'ls library/Harbour'",
          commandActions: [
            { type: "listFiles", command: "ls library/Harbour", path: "library/Harbour" },
          ],
        },
      ]);
      const start = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Switch off check",
      });
      const ended = await waitTurnEnded(env.core, start, env.events);
      expect(ended.state).toBe("landed");
      expect(workSteps(ended)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "command",
            value: "cat library/Harbour/Alpha.txt",
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "command",
            value: "rg berth library/Harbour",
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "command",
            value: "ls library/Harbour",
          }),
        }),
      ]);
    } finally {
      await env.core.close();
    }
  });

  it("never records a Codex search whose pattern is a copy path as a Document read, while keeping a real read in the same turn", async () => {
    const env = await startCodexCore(true);
    try {
      await env.setPlan([
        {
          id: "exec-rg-nofolder",
          command: "/bin/zsh -lc 'rg library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "search",
              command: "rg library/Harbour/Alpha.txt",
              query: "library/Harbour/Alpha.txt",
              path: null,
            },
          ],
        },
        {
          id: "exec-grep-root",
          command: "/bin/zsh -lc 'grep -rn library/Harbour/Alpha.txt .'",
          commandActions: [
            {
              type: "search",
              command: "grep -rn library/Harbour/Alpha.txt .",
              query: "library/Harbour/Alpha.txt",
              path: ".",
            },
          ],
        },
        {
          id: "exec-find-root",
          command: "/bin/zsh -lc 'find . -path ./library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "search",
              command: "find . -path ./library/Harbour/Alpha.txt",
              query: "./library/Harbour/Alpha.txt",
              path: ".",
            },
          ],
        },
        {
          id: "exec-rg-sub",
          command: "/bin/zsh -lc 'rg library/Harbour/Alpha.txt library/Harbour'",
          commandActions: [
            {
              type: "search",
              command: "rg library/Harbour/Alpha.txt library/Harbour",
              query: "library/Harbour/Alpha.txt",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-rg-file",
          command: "/bin/zsh -lc 'rg berth library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "search",
              command: "rg berth library/Harbour/Alpha.txt",
              query: "berth",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
      ]);
      const s1 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Search for Alpha's path without reading it",
      });
      const e1 = await waitTurnEnded(env.core, s1, env.events);
      expect(e1.state).toBe("landed");
      expect(workSteps(e1)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour/Alpha.txt",
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour/Alpha.txt",
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "./library/Harbour/Alpha.txt",
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour library/Harbour/Alpha.txt",
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour/Alpha.txt berth",
            inFolder: true,
            command: "rg berth library/Harbour/Alpha.txt",
            library: { kind: "document", name: "Alpha", query: "berth" },
          }),
        }),
      ]);
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 0,
        partial: 0,
        untouched: 2,
      });
      const act1 = await env.core.listAgentActivity(env.pairing.id);
      expect(act1.filter((row) => row.documentIds?.includes(env.alpha.id))).toHaveLength(0);

      // Searches + a real read of Alpha in the same turn record Alpha exactly once.
      await env.setPlan([
        {
          id: "exec-s2-nofolder",
          command: "/bin/zsh -lc 'rg library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "search",
              command: "rg library/Harbour/Alpha.txt",
              query: "library/Harbour/Alpha.txt",
              path: null,
            },
          ],
        },
        {
          id: "exec-s2-root",
          command: "/bin/zsh -lc 'grep -rn library/Harbour/Alpha.txt .'",
          commandActions: [
            {
              type: "search",
              command: "grep -rn library/Harbour/Alpha.txt .",
              query: "library/Harbour/Alpha.txt",
              path: ".",
            },
          ],
        },
        {
          id: "exec-s2-sub",
          command: "/bin/zsh -lc 'rg library/Harbour/Alpha.txt library/Harbour'",
          commandActions: [
            {
              type: "search",
              command: "rg library/Harbour/Alpha.txt library/Harbour",
              query: "library/Harbour/Alpha.txt",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-s2-list-lib",
          command: "/bin/zsh -lc 'ls library'",
          commandActions: [
            {
              type: "listFiles",
              command: "ls library",
              path: "library",
            },
          ],
        },
        {
          id: "exec-s2-rg-no-query",
          command: "/bin/zsh -lc 'rg 11.4 library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "search",
              command: "rg 11.4 library/Harbour/Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
        {
          id: "exec-s2-read",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "read",
              command: "cat library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
      ]);
      const s2 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Search for Alpha's path then really read Alpha",
      });
      const e2 = await waitTurnEnded(env.core, s2, env.events);
      expect(e2.state).toBe("landed");
      expect(workSteps(e2)).toEqual([
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour/Alpha.txt",
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour/Alpha.txt",
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour library/Harbour/Alpha.txt",
            inFolder: true,
            library: { kind: "document", name: "Alpha" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "list",
            value: "library",
            inFolder: true,
            command: "ls library",
            library: { kind: "library" },
          }),
        }),
        expect.objectContaining({
          kind: "own",
          action: expect.objectContaining({
            kind: "find",
            value: "library/Harbour/Alpha.txt 11.4",
            inFolder: true,
            command: "rg 11.4 library/Harbour/Alpha.txt",
            library: { kind: "document", name: "Alpha", query: "11.4" },
          }),
        }),
        expect.objectContaining({
          kind: "call",
          tool: "read_passages",
          summary: "Alpha",
          documentId: env.alpha.id,
        }),
      ]);
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 0,
        untouched: 1,
      });
      const act2 = await env.core.listAgentActivity(env.pairing.id);
      expect(act2.filter((row) => row.documentIds?.includes(env.alpha.id))).toHaveLength(1);
    } finally {
      await env.core.close();
    }
  });

  it("reads a copy through a grouped or semicolon-ended command and keeps other shapes raw", async () => {
    const env = await startCodexCore(true);
    try {
      const readOf = (id: string, inner: string) => ({
        id,
        command: `/bin/zsh -lc '${inner}'`,
        commandActions: [
          {
            type: "read",
            command: inner,
            name: "Alpha.txt",
            path: "library/Harbour/Alpha.txt",
          },
        ],
      });
      const alpha = "library/Harbour/Alpha.txt";
      const reads = [
        readOf("exec-semi", `cat ${alpha};`),
        readOf("exec-subshell", `(cat ${alpha})`),
        readOf("exec-brace", `{ cat ${alpha}; }`),
        readOf("exec-nested", `( { head -n 5 ${alpha}; } ; tail -n 5 ${alpha};)`),
      ];
      await env.setPlan(reads);
      const s1 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Grouped reads",
      });
      const e1 = await waitTurnEnded(env.core, s1, env.events);
      expect(e1.state).toBe("landed");
      expect(workSteps(e1)).toHaveLength(reads.length);
      expect(
        workSteps(e1).every(
          (s) => s.kind === "call" && s.tool === "read_passages" && s.documentId === env.alpha.id,
        ),
      ).toBe(true);

      const raw = [
        readOf("exec-command-cat", `command cat ${alpha}`),
        readOf("exec-env-cat", `env cat ${alpha}`),
        readOf("exec-after-group", `(cat ${alpha}) cat ${alpha}`),
        readOf("exec-double-semi", `cat ${alpha};;`),
        readOf("exec-brace-word", `{cat ${alpha}}`),
        readOf("exec-brace-no-semi", `{ cat ${alpha} }`),
        readOf("exec-open-group", `(cat ${alpha}`),
        readOf("exec-close-group", `cat ${alpha})`),
        readOf("exec-empty-group", `cat ${alpha}; ( )`),
        readOf("exec-and-end", `cat ${alpha} &&`),
      ];
      await env.setPlan(raw);
      const s2 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Other shapes",
      });
      const e2 = await waitTurnEnded(env.core, s2, env.events);
      expect(e2.state).toBe("landed");
      expect(workSteps(e2)).toHaveLength(raw.length);
      expect(workSteps(e2).every((s) => s.kind === "own" && s.action.kind === "command")).toBe(
        true,
      );
      expect(e2.reading?.kind).toBe("unknown");
    } finally {
      await env.core.close();
    }
  });

  it("trusts Codex read actions only for read-only commands and keeps rm, cp, touch, sed -i, and compound writes raw", async () => {
    const env = await startCodexCore(true);
    try {
      const nonReadCommands = [
        { id: "exec-rm", command: "/bin/zsh -lc 'rm library/Harbour/Alpha.txt'" },
        { id: "exec-cp", command: "/bin/zsh -lc 'cp other.txt library/Harbour/Alpha.txt'" },
        { id: "exec-touch", command: "/bin/zsh -lc 'touch library/Harbour/Alpha.txt'" },
        {
          id: "exec-sed-i",
          command: "/bin/zsh -lc \"sed -i '' 's/a/b/' library/Harbour/Alpha.txt\"",
        },
        {
          id: "exec-sed-w",
          command: "/bin/zsh -lc \"sed -n '1,1w copy.txt' library/Harbour/Alpha.txt\"",
        },
        {
          id: "exec-cat-touch",
          command: "/bin/zsh -lc 'cat library/Harbour/Alpha.txt && touch marker.txt'",
        },
        {
          id: "exec-env-cat",
          command: "/bin/zsh -lc 'env cat library/Harbour/Alpha.txt'",
        },
        {
          id: "exec-env-i-cat",
          command: "/bin/zsh -lc 'env -i cat library/Harbour/Alpha.txt'",
        },
      ];
      await env.setPlan(
        nonReadCommands.map((each) => ({
          id: each.id,
          command: each.command,
          commandActions: [
            {
              type: "read",
              command: each.command,
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        })),
      );
      const s1 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Non-read commands mislabelled as read",
      });
      const e1 = await waitTurnEnded(env.core, s1, env.events);
      expect(e1.state).toBe("landed");
      expect(workSteps(e1)).toHaveLength(nonReadCommands.length);
      expect(workSteps(e1).every((s) => s.kind === "own" && s.action.kind === "command")).toBe(
        true,
      );
      expect(e1.reading?.kind).toBe("unknown");
      const act1 = await env.core.listAgentActivity(env.pairing.id);
      expect(act1.filter((row) => row.documentIds?.includes(env.alpha.id))).toHaveLength(0);

      // Standard read-only commands in the allowlist still map to Document reads.
      await env.setPlan([
        {
          id: "exec-head",
          command: "/bin/zsh -lc 'head -n 5 library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "read",
              command: "head -n 5 library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
        {
          id: "exec-tail",
          command: "/bin/zsh -lc 'tail -n 5 library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "read",
              command: "tail -n 5 library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
        {
          id: "exec-nl",
          command: "/bin/zsh -lc 'nl -ba library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "read",
              command: "nl -ba library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
        {
          id: "exec-wc",
          command: "/bin/zsh -lc 'wc -l library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "read",
              command: "wc -l library/Harbour/Alpha.txt",
              name: "Alpha.txt",
              path: "library/Harbour/Alpha.txt",
            },
          ],
        },
      ]);
      const s2 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Allowlisted read-only commands",
      });
      const e2 = await waitTurnEnded(env.core, s2, env.events);
      expect(e2.state).toBe("landed");
      expect(workSteps(e2)).toHaveLength(4);
      expect(
        workSteps(e2).every(
          (s) => s.kind === "call" && s.tool === "read_passages" && s.documentId === env.alpha.id,
        ),
      ).toBe(true);
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 0,
        untouched: 1,
      });
      const act2 = await env.core.listAgentActivity(env.pairing.id);
      expect(act2.filter((row) => row.documentIds?.includes(env.alpha.id))).toHaveLength(1);

      // Chained or mutating commands labelled all-search or all-listFiles stay raw commands.
      await env.setPlan([
        {
          id: "exec-rg-rm",
          command: "/bin/zsh -lc 'rg berth library/Harbour && rm library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "search",
              command: "rg berth library/Harbour",
              query: "berth",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-find-delete",
          command: "/bin/zsh -lc 'find library/Harbour -name Alpha.txt -delete'",
          commandActions: [
            {
              type: "search",
              command: "find library/Harbour -name Alpha.txt -delete",
              query: "Alpha.txt",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-rg-pre",
          command: "/bin/zsh -lc 'rg --pre sh berth library/Harbour'",
          commandActions: [
            {
              type: "search",
              command: "rg --pre sh berth library/Harbour",
              query: "berth",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-ls-rm",
          command: "/bin/zsh -lc 'ls library/Harbour && rm library/Harbour/Alpha.txt'",
          commandActions: [
            {
              type: "listFiles",
              command: "ls library/Harbour",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-tree-out",
          command: "/bin/zsh -lc 'tree -o listing.txt library/Harbour'",
          commandActions: [
            {
              type: "listFiles",
              command: "tree -o listing.txt library/Harbour",
              path: "library/Harbour",
            },
          ],
        },
      ]);
      const s3 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Chained search and list commands with writes",
      });
      const e3 = await waitTurnEnded(env.core, s3, env.events);
      expect(e3.state).toBe("landed");
      expect(workSteps(e3)).toHaveLength(5);
      expect(workSteps(e3).every((s) => s.kind === "own" && s.action.kind === "command")).toBe(
        true,
      );
      expect(e3.reading?.kind).toBe("unknown");

      // Option-value `--` bypasses, program-executing flags, file-writing tree flags, and unknown
      // options on rg/grep/fd/find/tree/ls are refused by the positive allowlist.
      for (const unsafeSearch of [
        "rg -e -- --pre ./pre.sh library/Harbour",
        "rg -ie -- --pre ./pre.sh library/Harbour",
        "rg --regexp -- --pre ./pre.sh library/Harbour",
        "rg --regexp=-- --pre ./pre.sh library/Harbour",
        "rg -f -- --pre ./pre.sh library/Harbour",
        "rg -g -- --pre ./pre.sh library/Harbour",
        "rg -t -- --pre ./pre.sh library/Harbour",
        "rg --hostname-bin=./host.sh --hyperlink-format=default berth library/Harbour",
        "rg --unknown-future-flag berth library/Harbour",
        "grep -e -- --unknown-flag library/Harbour",
        "fd -E -- -x rm library/Harbour",
        "fd --unknown-flag library/Harbour",
        "find library/Harbour -exec rm {} +",
        "find library/Harbour -unknown-flag",
      ]) {
        expect(isReadOnlySearchCommand(unsafeSearch), unsafeSearch).toBe(false);
      }
      for (const unsafeList of [
        "tree -P -- -o out.txt library/Harbour",
        "tree -I -- -o out.txt library/Harbour",
        "tree -H -- -o out.txt library/Harbour",
        "tree -T -- -o out.txt library/Harbour",
        "tree -R -L 1 library/Harbour",
        "tree -Po '*' out.txt library/Harbour",
        "tree -Io '*.tmp' out.txt library/Harbour",
        "tree -L1o out.txt library/Harbour",
        "tree -Lo 1 out.txt library/Harbour",
        "tree -aPo '*' out.txt library/Harbour",
        "tree -LR 1 library/Harbour",
        "tree -PR '*' -L 1 library/Harbour",
        "tree -Po '*' library/Harbour/Alpha.txt library/Harbour",
        "tree --unknown-flag library/Harbour",
        "ls -I -- --unknown-flag library/Harbour",
        "fd -E -- --exec rm library/Harbour",
        "rg -e -- --files --pre ./pre.sh library/Harbour",
      ]) {
        expect(isReadOnlyListCommand(unsafeList), unsafeList).toBe(false);
      }
      for (const safeSearch of [
        "rg -- --pre library/Harbour",
        "rg -n -i -C 2 --glob '*.txt' berth library/Harbour",
        "grep -rn -e berth library/Harbour",
        "fd -e txt -d 2 library/Harbour",
        "find library/Harbour -maxdepth 2 -name '*.txt'",
      ]) {
        expect(isReadOnlySearchCommand(safeSearch), safeSearch).toBe(true);
      }
      for (const safeList of [
        "ls -la library/Harbour",
        "tree -L 2 -P '*.txt' library/Harbour",
        "tree -L2 library/Harbour",
        "tree -aL 1 library/Harbour",
        "tree -P '*' library/Harbour",
        "tree -aL2 library/Harbour",
        "rg --files library/Harbour",
      ]) {
        expect(isReadOnlyListCommand(safeList), safeList).toBe(true);
      }

      // End-to-end Codex turn with the exact bypass shapes: all stay raw commands, unknown reading.
      await env.setPlan([
        {
          id: "exec-rg-e-dashdash",
          command: "/bin/zsh -lc 'rg -e -- --pre ./pre.sh library/Harbour'",
          commandActions: [
            {
              type: "search",
              command: "rg -e -- --pre ./pre.sh library/Harbour",
              query: "--",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-rg-hostname-bin",
          command:
            "/bin/zsh -lc 'rg --hostname-bin=./host.sh --hyperlink-format=default berth library/Harbour'",
          commandActions: [
            {
              type: "search",
              command:
                "rg --hostname-bin=./host.sh --hyperlink-format=default berth library/Harbour",
              query: "berth",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-tree-P-dashdash",
          command: "/bin/zsh -lc 'tree -P -- -o out.txt library/Harbour'",
          commandActions: [
            {
              type: "listFiles",
              command: "tree -P -- -o out.txt library/Harbour",
              path: "library/Harbour",
            },
          ],
        },
        {
          id: "exec-tree-R",
          command: "/bin/zsh -lc 'tree -R -L 1 library/Harbour'",
          commandActions: [
            {
              type: "listFiles",
              command: "tree -R -L 1 library/Harbour",
              path: "library/Harbour",
            },
          ],
        },
      ]);
      const s4 = await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        conversationId: null,
        words: "Bypass flags on rg and tree",
      });
      const e4 = await waitTurnEnded(env.core, s4, env.events);
      expect(e4.state).toBe("landed");
      expect(workSteps(e4)).toHaveLength(4);
      expect(workSteps(e4).every((s) => s.kind === "own" && s.action.kind === "command")).toBe(
        true,
      );
      expect(e4.reading?.kind).toBe("unknown");

      // Codex search and listing refused AFTER item/started match refusal before start:
      // raw command step with by: "deny" and reading.kind === "unknown" (never "Didn't search files").
      const denyNextAsk = () => {
        const off = env.core.on("agents.noteTurn", (ev) => {
          for (const q of ev.questions ?? []) {
            void env.core.answerInNote(ev.conversationId, q.id, "deny");
          }
        });
        return off;
      };
      for (const approvalBeforeStart of [false, true]) {
        const stopDenying = denyNextAsk();
        try {
          await env.setPlan([
            {
              id: `exec-deny-search-${approvalBeforeStart ? "before" : "after"}`,
              command: "/bin/zsh -lc 'rg berth library/Harbour'",
              commandActions: [
                {
                  type: "search",
                  command: "rg berth library/Harbour",
                  query: "berth",
                  path: "library/Harbour",
                },
              ],
              approval: true,
              approvalBeforeStart,
            },
            {
              id: `exec-deny-list-${approvalBeforeStart ? "before" : "after"}`,
              command: "/bin/zsh -lc 'ls library/Harbour'",
              commandActions: [
                {
                  type: "listFiles",
                  command: "ls library/Harbour",
                  path: "library/Harbour",
                },
              ],
              approval: true,
              approvalBeforeStart,
            },
          ]);
          const sDeny = await env.core.askInNote({
            mindId: env.mind.id,
            pairingId: env.pairing.id,
            conversationId: null,
            words: `Denied search and list (${approvalBeforeStart ? "before" : "after"} start)`,
          });
          const eDeny = await waitTurnEnded(env.core, sDeny, env.events);
          expect(eDeny.state).toBe("landed");
          const deniedSteps = workSteps(eDeny);
          expect(deniedSteps).toHaveLength(2);
          expect(
            deniedSteps.every(
              (s) => s.kind === "own" && s.action.kind === "command" && s.by === "deny",
            ),
          ).toBe(true);
          expect(eDeny.reading?.kind).toBe("unknown");
        } finally {
          stopDenying();
        }
      }
    } finally {
      await env.core.close();
    }
  });
});
