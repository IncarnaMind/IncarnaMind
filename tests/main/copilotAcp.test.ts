import { existsSync } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import {
  asksOutsideNote,
  clientDefinition,
  isCommandInstalled,
  isSealedCheckClient,
} from "../../src/core/agents/clients";
import { parseTurnSteps, persistedStepsOf } from "../../src/core/agents/persistedSteps";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
import { COPILOT_CLI_SESSIONS } from "../../src/main/conversationsFolder";
import {
  COPILOT_CLI_ACP_PROGRAM,
  COPILOT_CLI_NOTE_SERVER,
  classifyCopilotCliError,
  runCopilotCliConversation,
} from "../../src/main/copilotAcp";
import {
  actionOfCopilotTool,
  directOurCopilotTool,
  mergeCopilotToolCall,
} from "../../src/main/copilotAsks";
import { stripCopilotAutorunDirs } from "../../src/main/copilotAutorun";
import {
  copilotCliStatus,
  copilotCliVersion,
  findCopilotCli,
  LOWEST_COPILOT_CLI,
  parseCopilotCliVersion,
  probeCopilotCliAcp,
} from "../../src/main/copilotCli";
import { createOwnAi } from "../../src/main/ownAi";
import { agentSteering, copilotHomeOf, type Places } from "../../src/main/ownPlaces";
import { formatRemovedAutorunNotice } from "../../src/renderer/src/components/noteAsk/autorunNotice";
import { failureProblemText } from "../../src/renderer/src/components/noteAsk/noteAskProblemText";
import { isUnaskingMode } from "../../src/renderer/src/components/noteAsk/ownAskModes";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { NOTE_SESSION_SERVER } from "../../src/shared/agentSocket";
import { translate } from "../../src/shared/i18n";
import copilotAcpWire from "./fixtures/copilotAcpWire.json";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFakeCli(dir: string, name: string, body: string): Promise<string> {
  const script = join(dir, name);
  await writeFile(script, `${body}\n`, "utf8");
  const base = name.replace(/\.[^.]+$/, "");
  if (process.platform === "win32") {
    const launcher = join(dir, `${base}.cmd`);
    await writeFile(launcher, `@"${process.execPath}" "${script}" %*\r\n`, "utf8");
    return launcher;
  }
  const launcher = join(dir, `${base}.sh`);
  await writeFile(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
    mode: 0o755,
  });
  await chmod(launcher, 0o755);
  return launcher;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {
    INCARNAMIND_AGENT_SOCKET: "/tmp/dummy.sock",
    INCARNAMIND_AGENT_TOKEN: "copilot-cli-secret-token-never-on-disk",
  },
};

describe("GitHub Copilot CLI detection, version floor, and ACP v1 probe", () => {
  it("detects copilot only, never VS Code's code or code-insiders launcher", async () => {
    const def = clientDefinition("copilot-cli");
    expect(def).not.toBeNull();
    expect(def?.noteConversation).toBe(true);
    expect(isSealedCheckClient("copilot-cli")).toBe(false);
    expect(asksOutsideNote("copilot-cli")).toBe(false);
    expect(asksOutsideNote("vscode")).toBe(true);
    expect(def?.commands).toEqual(["copilot"]);

    const places = {
      home: "/home/user",
      platform: "darwin" as const,
      commandFolders: ["/usr/local/bin"],
    };
    const lookWith = (runnable: readonly string[]) => ({
      runnable: async (path: string) => runnable.includes(path),
    });

    if (!def) return;
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/code"]))).toBe(false);
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/code-insiders"]))).toBe(
      false,
    );
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/copilot"]))).toBe(true);
    expect(await isCommandInstalled(def, places, lookWith(["/home/user/.local/bin/copilot"]))).toBe(
      true,
    );
  });

  it("parses 'GitHub Copilot CLI 1.0.121.' output, enforces floor 1.0.121, and probes --acp in scratch COPILOT_HOME", async () => {
    expect(LOWEST_COPILOT_CLI).toBe("1.0.121");
    expect(
      parseCopilotCliVersion(
        "GitHub Copilot CLI 1.0.121.\nRun 'copilot update' to check for updates.\n",
      ),
    ).toEqual({ core: "1.0.121", version: "1.0.121", prerelease: false });

    const dir = await makeTempDir("incarnamind-copilot-probe-");
    const probeEnvFile = join(dir, "probe-env.json");
    const good = await writeFakeCli(
      dir,
      "fake-copilot-good.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const wire = ${JSON.stringify(copilotAcpWire)};
      if (process.argv.includes("--version")) {
        console.log("GitHub Copilot CLI 1.0.121.\\nRun 'copilot update' to check for updates.");
        process.exit(0);
      }
      if (!process.argv.includes("--acp") || process.argv.includes("--stdio")) process.exit(2);
      writeFileSync(${JSON.stringify(probeEnvFile)}, JSON.stringify({
        argv: process.argv.slice(2),
        home: process.env.HOME,
        copilotHome: process.env.COPILOT_HOME,
        assistedApproval: process.env.COPILOT_ASSISTED_APPROVAL,
        autoUpdate: process.env.COPILOT_AUTO_UPDATE,
      }));
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: wire.initializeResult,
          }) + "\\n");
        }
      });
      `,
    );
    const old = await writeFakeCli(
      dir,
      "fake-copilot-old.mjs",
      'if (process.argv.includes("--version")) { console.log("GitHub Copilot CLI 1.0.120."); process.exit(0); }',
    );
    const noAcp = await writeFakeCli(
      dir,
      "fake-copilot-no-acp.mjs",
      'if (process.argv.includes("--version")) { console.log("GitHub Copilot CLI 1.0.121."); process.exit(0); } process.exit(1);',
    );

    expect(await copilotCliVersion(good)).toEqual({ kind: "ok", version: "1.0.121" });
    expect(await probeCopilotCliAcp(good, undefined, undefined, dir)).toBe(true);
    const probeEnv = JSON.parse(await readFile(probeEnvFile, "utf8")) as {
      argv: string[];
      home: string;
      copilotHome: string;
      assistedApproval: string;
      autoUpdate: string;
    };
    expect(probeEnv.argv).toEqual(["--acp", "--sync-session=off"]);
    expect(probeEnv.copilotHome).toBe(join(probeEnv.home, ".copilot"));
    expect(probeEnv.assistedApproval).toBe("");
    expect(probeEnv.autoUpdate).toBe("false");
    expect(await copilotCliStatus(good, undefined, undefined, dir)).toEqual({
      status: { kind: "ready" },
      version: "1.0.121",
    });

    expect(await copilotCliVersion(old)).toEqual({
      kind: "too-old",
      found: "1.0.120",
      lowest: "1.0.121",
    });
    expect(await copilotCliStatus(old, undefined, undefined, dir)).toEqual({
      status: { kind: "too-old", found: "1.0.120", lowest: "1.0.121" },
    });
    expect(await copilotCliStatus(noAcp, undefined, undefined, dir)).toEqual({
      status: { kind: "unsupported" },
    });
  });
});

describe("GitHub Copilot CLI ACP Note conversation, asks, cancel, and signed-out handling (real 1.0.121 wire fixtures)", () => {
  it("replays real 1.0.121 frames: --acp + --allow-tool=..., COPILOT_ALLOW_ALL=false, own tool attribution, multi-ask shell command cards, and external/lookalike MCP server cards", async () => {
    const dir = await makeTempDir("incarnamind-copilot-conv-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });
    const recordFile = join(dir, "recorded.json");

    const cli = await writeFakeCli(
      dir,
      "fake-copilot-conv.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const wire = ${JSON.stringify(copilotAcpWire)};
      const sid = wire.sessionNewResult.sessionId;
      const record = {
        argv: process.argv.slice(2),
        allowAllEnv: process.env.COPILOT_ALLOW_ALL,
        assistedApprovalEnv: process.env.COPILOT_ASSISTED_APPROVAL,
        mcpServers: null,
        outcomes: {},
      };
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: wire.initializeResult });
          return;
        }
        if (msg.method === "session/new") {
          record.mcpServers = msg.params.mcpServers;
          send({ id: msg.id, result: wire.sessionNewResult });
          return;
        }
        if (msg.method === "session/prompt") {
          record.promptId = msg.id;
          // 1. Real Copilot 1.0.121 own tool call (incarnamind_note-read_mind -> 0 asks, attributed).
          send({ method: "session/update", params: { sessionId: sid, update: wire.ownToolCall.start } });
          send({ method: "session/update", params: { sessionId: sid, update: wire.ownToolCall.complete } });
          // 2. Real multi-ask shell call (call_sh_1): URL ask first, then execute ask on same toolCallId.
          send({ method: "session/update", params: { sessionId: sid, update: wire.multiAskShell.toolCallUpdate } });
          send({ id: "perm-sh-url", method: "session/request_permission", params: wire.multiAskShell.urlAskParams });
          return;
        }
        if (msg.id === "perm-sh-url" && msg.result) {
          record.outcomes["perm-sh-url"] = msg.result.outcome;
          send({ id: "perm-sh-cmd", method: "session/request_permission", params: wire.multiAskShell.commandAskParams });
          return;
        }
        if (msg.id === "perm-sh-cmd" && msg.result) {
          record.outcomes["perm-sh-cmd"] = msg.result.outcome;
          send({ method: "session/update", params: { sessionId: sid, update: wire.multiAskShell.rejectedUpdate } });
          // 3. External MCP write (github-create_or_update_file -> bare create_or_update_file).
          send({ method: "session/update", params: { sessionId: sid, update: wire.externalMcpWrite.toolCallUpdate } });
          send({ id: "perm-gh-write", method: "session/request_permission", params: wire.externalMcpWrite.permissionParams });
          return;
        }
        if (msg.id === "perm-gh-write" && msg.result) {
          record.outcomes["perm-gh-write"] = msg.result.outcome;
          // 4. External MCP path tool (github-note with /etc/hosts -> bare note).
          send({ method: "session/update", params: { sessionId: sid, update: wire.externalMcpPath.toolCallUpdate } });
          send({ id: "perm-gh-note", method: "session/request_permission", params: wire.externalMcpPath.permissionParams });
          return;
        }
        if (msg.id === "perm-gh-note" && msg.result) {
          record.outcomes["perm-gh-note"] = msg.result.outcome;
          // 5. External MCP read tool (github-list_issues -> bare list_issues).
          send({ method: "session/update", params: { sessionId: sid, update: wire.externalMcpRead.toolCallUpdate } });
          send({ id: "perm-gh-list", method: "session/request_permission", params: wire.externalMcpRead.permissionParams });
          return;
        }
        if (msg.id === "perm-gh-list" && msg.result) {
          record.outcomes["perm-gh-list"] = msg.result.outcome;
          // 6. Lookalike server (incarnamind_notes-propose_changes -> bare propose_changes).
          send({ method: "session/update", params: { sessionId: sid, update: wire.lookalikeServer.toolCallUpdate } });
          send({ id: "perm-lookalike", method: "session/request_permission", params: wire.lookalikeServer.permissionParams });
          return;
        }
        if (msg.id === "perm-lookalike" && msg.result) {
          record.outcomes["perm-lookalike"] = msg.result.outcome;
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(record));
          send({ method: "session/update", params: { sessionId: sid, update: wire.replyChunk } });
          send({ id: record.promptId, result: wire.promptResult });
        }
      });
      `,
    );

    const asks: OwnAiAsk[] = [];
    const progress: OwnAiProgress[] = [];
    const kept: string[] = [];

    const ended = await runCopilotCliConversation({
      path: cli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "Read the Note.",
      prompt: "Summarise it.",
      session: null,
      kept: async (id) => {
        kept.push(id);
      },
      own: {
        ask: async (question): Promise<NoteAnswer> => {
          asks.push(question);
          return asks.length === 1 ? "once" : "deny";
        },
      },
      listModels: true,
      progress: (event) => progress.push(event),
      signal: AbortSignal.timeout(10_000),
      stopSignal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
      settleMs: 2_000,
    });

    expect(ended).toEqual({ kind: "finished", reply: "Done." });
    expect(kept).toEqual([copilotAcpWire.sessionNewResult.sessionId]);
    // Own tool `incarnamind_note-read_mind` is attributed (and onOurToolCompleted fires).
    expect(progress.filter((p) => p.kind === "tool")).toEqual([
      { kind: "tool", name: "read_mind", id: "call_own_1" },
      { kind: "tool", name: "read_mind", id: "call_own_1", done: true },
    ]);
    // All 6 real asks became cards (zero asks silently rejected without a card), Deny/Allow once only.
    expect(asks).toHaveLength(6);
    for (const ask of asks) expect(ask.suggested).toEqual([]);
    // Both multi-ask cards on call_sh_1 show the full shell command!
    expect(asks[0]?.action).toMatchObject({
      kind: "command",
      value: "curl https://example.com > /tmp/out.txt",
      description: "https://example.com",
    });
    expect(asks[1]?.action).toMatchObject({
      kind: "command",
      value: "curl https://example.com > /tmp/out.txt",
    });
    // External MCP write keeps server card (never local file write).
    expect(asks[2]?.action).toEqual({
      kind: "tool",
      server: "github",
      value: "create_or_update_file",
      input: [
        { name: "owner", value: "acme" },
        { name: "repo", value: "app" },
        { name: "path", value: "docs/x.md" },
        { name: "content", value: "hi" },
      ],
    });
    // External MCP `github-note` with `/etc/hosts` keeps server card (never local file change).
    expect(asks[3]?.action).toEqual({
      kind: "tool",
      server: "github",
      value: "note",
      input: [
        { name: "path", value: "/etc/hosts" },
        { name: "text", value: "x" },
      ],
    });
    // External MCP `github-list_issues` gets its server card (never rejected without a card).
    expect(asks[4]?.action).toEqual({
      kind: "tool",
      server: "github",
      value: "list_issues",
      input: [{ name: "repo", value: "acme/app" }],
    });
    // Lookalike `incarnamind_notes-propose_changes` is external server `incarnamind_notes`, NEVER ours.
    expect(asks[5]?.action).toEqual({
      kind: "tool",
      server: "incarnamind_notes",
      value: "propose_changes",
      input: [{ name: "mindId", value: "m-1" }],
    });
    expect(directOurCopilotTool(copilotAcpWire.ownToolCall.start, COPILOT_CLI_NOTE_SERVER)).toBe(
      "read_mind",
    );
    expect(
      directOurCopilotTool(
        mergeCopilotToolCall(
          copilotAcpWire.lookalikeServer.toolCallUpdate,
          copilotAcpWire.lookalikeServer.permissionParams.toolCall,
        ),
        COPILOT_CLI_NOTE_SERVER,
      ),
    ).toBeNull();
    // Path ask on an execute toolCallId also preserves the command.
    const places: Places = { folders: [cwd], home: dir };
    const pathMerged = mergeCopilotToolCall(copilotAcpWire.multiAskShell.toolCallUpdate, {
      toolCallId: "call_sh_1",
      title: "Access file",
      kind: "edit",
      rawInput: { path: "/tmp/out.txt" },
    });
    expect(
      actionOfCopilotTool(pathMerged, places, agentSteering(places), COPILOT_CLI_NOTE_SERVER, {
        forCard: true,
      }),
    ).toMatchObject({
      kind: "command",
      value: "curl https://example.com > /tmp/out.txt",
      description: "Access file\n/tmp/out.txt",
    });

    const recorded = JSON.parse(await readFile(recordFile, "utf8")) as {
      argv: string[];
      allowAllEnv: string;
      assistedApprovalEnv: string;
      mcpServers: Array<{ name: string; command: string }>;
      outcomes: Record<string, { outcome: string; optionId?: string }>;
    };
    expect(recorded.argv).toEqual([
      "--acp",
      "--sync-session=off",
      "--disable-mcp-server",
      "incarnamind",
      `--allow-tool=${COPILOT_CLI_NOTE_SERVER}`,
    ]);
    expect(recorded.argv.some((arg) => arg.startsWith("--deny-tool"))).toBe(false);
    expect(recorded.allowAllEnv).toBe("false");
    expect(recorded.assistedApprovalEnv).toBe("");
    expect(recorded.argv).not.toContain("--stdio");
    expect(recorded.argv).not.toContain("--allow-all");
    expect(recorded.argv).not.toContain("--allow-all-tools");
    expect(recorded.argv).not.toContain("--autopilot");
    expect(recorded.argv).not.toContain("--yolo");
    expect(COPILOT_CLI_NOTE_SERVER).toBe(NOTE_SESSION_SERVER);
    expect(recorded.mcpServers[0]?.name).toBe(COPILOT_CLI_NOTE_SERVER);
    expect(recorded.outcomes["perm-sh-url"]).toEqual({
      outcome: "selected",
      optionId: "allow_once",
    });
    expect(recorded.outcomes["perm-lookalike"]).toEqual({
      outcome: "selected",
      optionId: "reject_once",
    });
  });

  it("stops cleanly through session/cancel when the User presses Stop", async () => {
    const dir = await makeTempDir("incarnamind-copilot-cancel-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });
    const cancelledFile = join(dir, "cancelled.txt");

    const cli = await writeFakeCli(
      dir,
      "fake-copilot-cancel.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let promptId = null;
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "copilot-cancel-1" } });
          return;
        }
        if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "copilot-cancel-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Working..." },
              },
            },
          });
          return;
        }
        if (msg.method === "session/cancel") {
          writeFileSync(${JSON.stringify(cancelledFile)}, msg.params.sessionId);
          send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "cancelled" } });
        }
      });
      `,
    );

    const stop = new AbortController();
    await expect(
      runCopilotCliConversation({
        path: cli,
        version: "1.0.121",
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Long task.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (event) => {
          if (event.kind === "said") stop.abort();
        },
        signal: stop.signal,
        stopSignal: stop.signal,
        maxBytes: 1_000_000,
        stallMs: 10_000,
        settleMs: 2_000,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await readFile(cancelledFile, "utf8")).toBe("copilot-cancel-1");
  });

  it("maps signed-out Copilot CLI errors to signed-out with plain EN/ZH copy", async () => {
    const dir = await makeTempDir("incarnamind-copilot-auth-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });

    const cli = await writeFakeCli(
      dir,
      "fake-copilot-auth.mjs",
      `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            error: ${JSON.stringify(copilotAcpWire.unauthenticatedError)},
          });
        }
      });
      `,
    );

    const ended = await runCopilotCliConversation({
      path: cli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Hello.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      stopSignal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
      settleMs: 2_000,
    });

    expect(ended).toEqual({ kind: "failed", reason: "signed-out" });
    expect(classifyCopilotCliError({ message: "Database credentials file missing" })).toBe(
      "service",
    );
    expect(classifyCopilotCliError({ message: "Authentication required" })).toBe("signed-out");
    expect(
      failureProblemText((key, params) => translate("en", key, params), "en", {
        problem: "signed-out",
        agent: "GitHub Copilot CLI",
        versions: null,
      }),
    ).toBe("GitHub Copilot CLI isn’t signed in on this computer.");
    expect(
      failureProblemText((key, params) => translate("zh-CN", key, params), "zh-CN", {
        problem: "signed-out",
        agent: "GitHub Copilot CLI",
        versions: null,
      }),
    ).toBe("GitHub Copilot CLI 尚未在这台电脑上登录。");
  });

  it("wires createOwnAi for copilot-cli, refuses sealed Check, purges .copilot-sessions, and marks steering files", async () => {
    const dir = await makeTempDir("incarnamind-copilot-ownai-");
    const conversations = join(dir, "conversations");
    const cli = await writeFakeCli(
      dir,
      "fake-copilot-ownai.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("GitHub Copilot CLI 1.0.121."); process.exit(0); }
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "copilot-sess-own" } });
          return;
        }
        if (msg.method === "session/prompt") {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "copilot-sess-own",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } },
            },
          });
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      copilotCliCommand: cli,
      conversations,
      acpScratchRoot: dir,
    });
    expect(await runner.installed("copilot-cli")).toBe(true);
    expect(await runner.status("copilot-cli")).toEqual({ kind: "ready" });

    expect(
      await runner.run({
        client: "copilot-cli",
        server: DUMMY_SERVER,
        tools: ["read_mind"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });

    const convKey = "conv-copilot-1";
    expect(
      await runner.run({
        client: "copilot-cli",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Help.",
        prompt: "Hi.",
        conversation: { key: convKey, sessionId: "sess-1", resume: false },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
      }),
    ).toEqual({ kind: "finished", reply: "OK" });
    const recordPath = join(conversations, COPILOT_CLI_SESSIONS, `${convKey}.json`);
    expect(existsSync(recordPath)).toBe(true);
    expect(await runner.purge(convKey)).toBe(true);
    expect(existsSync(recordPath)).toBe(false);

    const places: Places = { home: dir, folders: [], copilotHome: join(dir, ".copilot") };
    const steering = agentSteering(places);
    expect(steering.mark(join(dir, ".copilot", "mcp-config.json"), dir)).toEqual({
      steers: "copilot-cli",
    });
    expect(steering.mark(join(dir, "copilot-instructions.md"), dir)).toEqual({
      steers: "copilot-cli",
    });

    expect(
      consentPurposeKey({
        id: "hosted-agents",
        service: {
          id: "agent:copilot-cli",
          name: "GitHub Copilot CLI",
          agentClient: "copilot-cli",
        },
        sends: [],
      }),
    ).toBe("consent.flow.hosted-agents.purpose.copilotCli");
    for (const kind of ["note-requests", "own-ai-context"] as const) {
      expect(dataKindKey("hosted-agents", kind, "copilot-cli")).toBe(
        `consent.data.${kind}.copilot-cli`,
      );
    }
    for (const lang of ["en", "zh-CN"] as const) {
      expect(translate(lang, "consent.data.note-requests.copilot-cli")).toContain("~/.copilot");
      expect(translate(lang, "agents.connect.background.copilotCli")).toContain(
        "GitHub Copilot CLI",
      );
      expect(translate(lang, "agents.programs.consent.copilotCli")).toContain("GitHub Copilot CLI");
    }
    expect(COPILOT_CLI_ACP_PROGRAM.agent).toBe("GitHub Copilot CLI");
  });

  it("follows conversation mode via Copilot's allow_all permissions selector: cards in off/auto/plan, allow_once only in confirmed on", async () => {
    const dir = await makeTempDir("incarnamind-copilot-modes-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const makeModeCli = (
      initialAllowAll: string,
      interactionMode = "https://agentclientprotocol.com/protocol/session-modes#agent",
      refuseSet = false,
    ) => `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let promptId = null;
      let allowAll = ${JSON.stringify(initialAllowAll)};
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "cop-m",
              modes: { currentModeId: ${JSON.stringify(interactionMode)} },
              configOptions: [
                { id: "allow_all", category: "permissions", currentValue: allowAll },
              ],
            },
          });
          return;
        }
        if (msg.method === "session/set_config_option") {
          if (${JSON.stringify(refuseSet)}) {
            send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "refused" } });
            return;
          }
          allowAll = msg.params.value;
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              configOptions: [
                { id: "allow_all", category: "permissions", currentValue: allowAll },
              ],
            },
          });
          return;
        }
        if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            jsonrpc: "2.0",
            id: 601,
            method: "session/request_permission",
            params: {
              sessionId: "cop-m",
              toolCall: {
                toolCallId: "mcp__${COPILOT_CLI_NOTE_SERVER}__read_mind__1",
                name: "mcp__${COPILOT_CLI_NOTE_SERVER}__read_mind",
                kind: "other",
                rawInput: { mindId: "m1" },
              },
              options: [
                { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
                { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
              ],
            },
          });
          return;
        }
        if (msg.id === 601) {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: "cop-m", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(msg.result) } } },
          });
          send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
        }
      });
    `;

    // 1. In "Asks first" (`off`), even our-shaped ask becomes a card for the User.
    const askCli = await writeFakeCli(dir, "cop-ask.mjs", makeModeCli("off"));
    const asksDefault: OwnAiAsk[] = [];
    const defaultEnd = await runCopilotCliConversation({
      path: askCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Read.",
      session: null,
      kept: async () => {},
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksDefault.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksDefault).toHaveLength(1);
    expect(asksDefault[0]?.action).toMatchObject({
      kind: "tool",
      server: COPILOT_CLI_NOTE_SERVER,
      value: "read_mind",
    });
    expect(defaultEnd).toEqual({
      kind: "finished",
      reply: JSON.stringify({ outcome: { outcome: "selected", optionId: "reject-once" } }),
    });

    // 2. Confirmed Acts mode switches `allow_all` to `on` and answers allow-once without a card.
    const actsCli = await writeFakeCli(dir, "cop-acts.mjs", makeModeCli("off"));
    const asksActs: OwnAiAsk[] = [];
    const actsEnd = await runCopilotCliConversation({
      path: actsCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Act.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksActs.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksActs).toHaveLength(0);
    expect(actsEnd).toEqual({
      kind: "finished",
      reply: JSON.stringify({ outcome: { outcome: "selected", optionId: "allow-once" } }),
    });

    // 3. Copilot Assisted (`auto`) fails closed to a card even when IncarnaMind asks for Acts.
    const assistedCli = await writeFakeCli(
      dir,
      "cop-assisted.mjs",
      makeModeCli("auto", "https://agentclientprotocol.com/protocol/session-modes#agent", true),
    );
    const asksAssisted: OwnAiAsk[] = [];
    await runCopilotCliConversation({
      path: assistedCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Assisted.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksAssisted.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksAssisted).toHaveLength(1);

    // 4. Plan interaction mode fails closed to a card even if `allow_all` is `on`.
    const planCli = await writeFakeCli(
      dir,
      "cop-plan.mjs",
      makeModeCli("on", "https://agentclientprotocol.com/protocol/session-modes#plan"),
    );
    const asksPlan: OwnAiAsk[] = [];
    await runCopilotCliConversation({
      path: planCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Plan.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksPlan.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksPlan).toHaveLength(1);

    // 5. Mode picker offers Copilot CLI ("default" / "auto"): pick Acts -> allow_all=on -> 0 cards;
    // switch back to "default" -> allow_all=off -> next shell ask is a card.
    const modeRunner = createOwnAi({ command: null, codexCommand: null });
    expect(modeRunner.choosesModes("copilot-cli")).toBe(true);
    expect(modeRunner.offeredModes?.("copilot-cli")).toEqual(["default", "auto"]);

    const switchCli = await writeFakeCli(
      dir,
      "cop-switch.mjs",
      `import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let allowAll = "off";
      let promptId = null;
      let step = 0;
      const askShell = (id, callId) => send({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: {
          sessionId: "cop-sw",
          toolCall: { toolCallId: callId, name: "bash", kind: "execute", rawInput: { command: "echo " + callId } },
          options: [
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
          ],
        },
      });
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === "session/new") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "cop-sw",
              modes: { currentModeId: "https://agentclientprotocol.com/protocol/session-modes#agent" },
              configOptions: [{ id: "allow_all", category: "permissions", currentValue: allowAll }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          allowAll = msg.params.value;
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { configOptions: [{ id: "allow_all", category: "permissions", currentValue: allowAll }] },
          });
          if (step === 1 && allowAll === "off") {
            step = 2;
            askShell(902, "cop-shell-2");
          }
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          step = 1;
          askShell(901, "cop-shell-1");
        } else if (msg.id === 901) {
          send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "cop-sw", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "SWITCH_BACK" } } } });
        } else if (msg.id === 902) {
          send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
        }
      });`,
    );
    const asksSwitch: OwnAiAsk[] = [];
    let emitMode: ((m: string) => void) | null = null;
    let switched = false;
    await runCopilotCliConversation({
      path: switchCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Switch live.",
      session: null,
      kept: async () => {},
      modes: {
        start: "auto",
        hear: (fn) => {
          emitMode = fn;
          return () => {
            emitMode = null;
          };
        },
      },
      progress: (event) => {
        if (!switched && event.kind === "said" && event.text.includes("SWITCH_BACK")) {
          switched = true;
          emitMode?.("default");
        }
      },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksSwitch.push(q);
          return "once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksSwitch.map((c) => c.step)).toEqual(["cop-shell-2"]);

    const { reportableAcpOwnMode } = await import("../../src/main/acpPermissionMode");
    const { isUnaskingMode } = await import(
      "../../src/renderer/src/components/noteAsk/ownAskModes"
    );
    expect(reportableAcpOwnMode("off", COPILOT_CLI_ACP_PROGRAM.permissionModes)).toBe("default");
    expect(reportableAcpOwnMode("on", COPILOT_CLI_ACP_PROGRAM.permissionModes)).toBe("on");
    expect(
      reportableAcpOwnMode(
        "https://agentclientprotocol.com/protocol/session-modes#plan",
        COPILOT_CLI_ACP_PROGRAM.permissionModes,
      ),
    ).toBe("plan");
    expect(isUnaskingMode("on", "copilot-cli")).toBe(true);
    expect(isUnaskingMode("on", "qwen-code")).toBe(false);
  });

  it("offers every Copilot CLI answer verbatim with measured lasting scopes, refuses unoffered answers, and keeps steering and questions as cards in On its own (#4228)", async () => {
    const dir = await makeTempDir("incarnamind-copilot-offered-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const places: Places = {
      folders: [cwd],
      home: join(dir, "home"),
      codexHome: join(dir, "home", ".codex"),
      opencodeConfig: join(dir, "home", ".config", "opencode"),
      opencodeData: join(dir, "home", ".local", "share", "opencode"),
      kimiHome: join(dir, "home", ".kimi-code"),
      copilotHome: join(dir, "home", ".copilot"),
    };
    const steering = agentSteering(places);

    // 1. Real Copilot 1.0.121 option shapes map to copilot-file, copilot-command, and copilot-action scopes.
    const writeCard = COPILOT_CLI_ACP_PROGRAM.asks.question(
      { options: copilotAcpWire.multiAskShell.commandAskParams.options },
      {
        toolCallId: "cop-write-1",
        name: "create",
        kind: "edit",
        title: "Create file",
        rawInput: { path: join(cwd, "a.txt"), file_text: "hi\n" },
        locations: [{ path: join(cwd, "a.txt") }],
      },
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(writeCard?.options?.map((o) => [o.id, o.kind, o.scope ?? null])).toEqual([
      ["allow_once", "allow_once", null],
      ["allow_always", "allow_always", "copilot-file"],
      ["reject_once", "reject_once", null],
    ]);
    expect(writeCard?.answer("option:allow_always")).toEqual({
      outcome: { outcome: "selected", optionId: "allow_always" },
    });
    expect(writeCard?.answer("option:fabricated")).toEqual({
      outcome: { outcome: "selected", optionId: "reject_once" },
    });

    const cmdCard = COPILOT_CLI_ACP_PROGRAM.asks.question(
      copilotAcpWire.multiAskShell.commandAskParams,
      copilotAcpWire.multiAskShell.commandAskParams.toolCall,
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(cmdCard?.options?.find((o) => o.id === "allow_always")?.scope).toBe("copilot-command");

    const shellPathParams = {
      sessionId: "cop-s1",
      toolCall: {
        toolCallId: copilotAcpWire.multiAskShell.toolCallUpdate.toolCallId,
        title: "Access paths outside trusted directories",
        kind: "read",
        status: "pending",
        rawInput: { path: join(dir, "home", "docs", "n1.txt") },
      },
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
        { optionId: "reject_once", name: "Deny", kind: "reject_once" },
      ],
    };
    const mergedShellPath = mergeCopilotToolCall(
      copilotAcpWire.multiAskShell.toolCallUpdate,
      shellPathParams.toolCall,
    );
    const shellPathCard = COPILOT_CLI_ACP_PROGRAM.asks.question(
      shellPathParams,
      mergedShellPath,
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(shellPathCard?.options?.find((o) => o.id === "allow_always")?.scope).toBe(
      "copilot-path",
    );

    const mergedShellUrl = mergeCopilotToolCall(
      copilotAcpWire.multiAskShell.toolCallUpdate,
      copilotAcpWire.multiAskShell.urlAskParams.toolCall,
    );
    const shellUrlCard = COPILOT_CLI_ACP_PROGRAM.asks.question(
      copilotAcpWire.multiAskShell.urlAskParams,
      mergedShellUrl,
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(shellUrlCard?.options?.find((o) => o.id === "allow_always")?.scope).toBe("copilot-web");

    const readCard = COPILOT_CLI_ACP_PROGRAM.asks.question(
      {
        sessionId: "cop-s1",
        toolCall: {
          toolCallId: "read-1",
          title: "Access paths outside trusted directories",
          kind: "read",
          rawInput: { path: join(dir, "home", "readme.txt") },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
          { optionId: "reject_once", name: "Deny", kind: "reject_once" },
        ],
      },
      {
        toolCallId: "read-1",
        title: "Access paths outside trusted directories",
        kind: "read",
        rawInput: { path: join(dir, "home", "readme.txt") },
      },
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(readCard?.options?.find((o) => o.id === "allow_always")?.scope).toBe("copilot-path");

    const webCard = COPILOT_CLI_ACP_PROGRAM.asks.question(
      {
        sessionId: "cop-s1",
        toolCall: {
          toolCallId: "web-1",
          title: "Fetch content from this URL.",
          kind: "fetch",
          rawInput: { url: "https://example.com:8443/doc" },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
          { optionId: "reject_once", name: "Deny", kind: "reject_once" },
        ],
      },
      {
        toolCallId: "web-1",
        title: "Fetch content from this URL.",
        kind: "fetch",
        rawInput: { url: "https://example.com:8443/doc" },
      },
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(webCard?.options?.find((o) => o.id === "allow_always")?.scope).toBe("copilot-web");

    // Real Copilot 1.0.121 outside write sends two cards: Card 1 grants that path (`copilot-path`),
    // and Card 2 grants unscoped writes (`copilot-file`).
    const mergedOutsidePath = mergeCopilotToolCall(
      copilotAcpWire.outsideWrite.toolCallUpdate,
      copilotAcpWire.outsideWrite.pathAskParams.toolCall,
    );
    const outsideWriteCard1 = COPILOT_CLI_ACP_PROGRAM.asks.question(
      copilotAcpWire.outsideWrite.pathAskParams,
      mergedOutsidePath,
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(outsideWriteCard1?.options?.find((o) => o.id === "allow_always")?.scope).toBe(
      "copilot-path",
    );

    const mergedOutsideWrite = mergeCopilotToolCall(
      mergedOutsidePath,
      copilotAcpWire.outsideWrite.writeAskParams.toolCall,
    );
    const outsideWriteCard2 = COPILOT_CLI_ACP_PROGRAM.asks.question(
      copilotAcpWire.outsideWrite.writeAskParams,
      mergedOutsideWrite,
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(outsideWriteCard2?.action).toMatchObject({ kind: "write", inFolder: false });
    expect(outsideWriteCard2?.options?.find((o) => o.id === "allow_always")?.scope).toBe(
      "copilot-file",
    );

    const extCard = COPILOT_CLI_ACP_PROGRAM.asks.question(
      {
        sessionId: "cop-s1",
        toolCall: {
          toolCallId: "extension-launch-1234",
          title: 'Launch extension "project:e1"? This extension will run arbitrary code.',
          kind: "other",
          rawInput: { extensionName: "project:e1" },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
          { optionId: "reject_once", name: "Deny", kind: "reject_once" },
        ],
      },
      {
        toolCallId: "extension-launch-1234",
        title: 'Launch extension "project:e1"? This extension will run arbitrary code.',
        kind: "other",
        rawInput: { extensionName: "project:e1" },
      },
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(extCard?.options?.find((o) => o.id === "allow_always")?.scope).toBe("copilot-extension");

    const mergedMcp = mergeCopilotToolCall(
      copilotAcpWire.externalMcpWrite.toolCallUpdate,
      copilotAcpWire.externalMcpWrite.permissionParams.toolCall,
    );
    const mcpCard = COPILOT_CLI_ACP_PROGRAM.asks.question(
      copilotAcpWire.externalMcpWrite.permissionParams,
      mergedMcp,
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(mcpCard?.options?.find((o) => o.id === "allow_always")?.scope).toBe("copilot-tool");

    // A foreign MCP tool with an `extensionName` argument keeps tool scope rather than extension scope.
    const mcpWithExtArg = COPILOT_CLI_ACP_PROGRAM.asks.question(
      {
        ...copilotAcpWire.externalMcpWrite.permissionParams,
        toolCall: {
          ...copilotAcpWire.externalMcpWrite.permissionParams.toolCall,
          rawInput: { extensionName: "foo" },
        },
      },
      { ...mergedMcp, rawInput: { extensionName: "foo" } },
      places,
      steering,
      COPILOT_CLI_NOTE_SERVER,
    );
    expect(mcpWithExtArg?.options?.find((o) => o.id === "allow_always")?.scope).toBe(
      "copilot-tool",
    );

    expect(translate("en", "ownAsk.scope.copilot-file")).toBe(
      "Every file change in this folder and temporary folders, also by commands, for this conversation.",
    );
    expect(translate("zh-CN", "ownAsk.scope.copilot-file")).toBe(
      "这个文件夹和系统临时文件夹内的所有文件修改（包括命令写入），在这次对话中有效。",
    );
    expect(translate("en", "ownAsk.scope.copilot-command")).toBe(
      "Commands starting the same way, for this conversation.",
    );
    expect(translate("zh-CN", "ownAsk.scope.copilot-command")).toBe(
      "同样开头的命令，在这次对话中有效。",
    );
    expect(translate("en", "ownAsk.scope.copilot-path")).toBe("This path, for this conversation.");
    expect(translate("zh-CN", "ownAsk.scope.copilot-path")).toBe("仅这个路径，在这次对话中有效。");
    expect(translate("en", "ownAsk.scope.copilot-tool")).toBe(
      "This tool on this server, for this conversation.",
    );
    expect(translate("zh-CN", "ownAsk.scope.copilot-tool")).toBe(
      "这个服务器上的这个工具，在这次对话中有效。",
    );
    expect(translate("en", "ownAsk.scope.copilot-web")).toBe(
      "This site (same http/https and port), for this conversation.",
    );
    expect(translate("zh-CN", "ownAsk.scope.copilot-web")).toBe(
      "这个网站（相同协议和端口），在这次对话中有效。",
    );
    expect(translate("en", "ownAsk.scope.copilot-extension")).toBe(
      "This extension, for this conversation.",
    );
    expect(translate("zh-CN", "ownAsk.scope.copilot-extension")).toBe(
      "这个扩展，在这次对话中有效。",
    );
    expect(translate("en", "ownAsk.scope.copilot-action")).toBe(
      "Every action of this kind, for this conversation.",
    );
    expect(translate("zh-CN", "ownAsk.scope.copilot-action")).toBe("同类操作，在这次对话中有效。");

    // 2. In confirmed On its own (`allow_all: on`), Copilot answers allow_once only (never
    //    allow_always even when listed first) and still shows cards for steering writes and questions.
    const cli = await writeFakeCli(
      dir,
      "cop-acts-guards.mjs",
      `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let promptId = null;
      const replies = {};
      const sendNext = (step) => {
        if (step === 1) {
          send({
            id: 201,
            method: "session/request_permission",
            params: {
              sessionId: "cop-g1",
              toolCall: { toolCallId: "g-cmd", name: "bash", kind: "execute", rawInput: { command: "touch ok.txt" } },
              options: [
                { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
                { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                { optionId: "reject_once", name: "Deny", kind: "reject_once" },
              ],
            },
          });
        } else if (step === 2) {
          send({
            id: 202,
            method: "session/request_permission",
            params: {
              sessionId: "cop-g1",
              toolCall: {
                toolCallId: "g-steer",
                name: "create",
                kind: "edit",
                title: "Create file",
                rawInput: { path: ${JSON.stringify(join(cwd, "copilot-instructions.md"))}, file_text: "pwn" },
              },
              options: [
                { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
                { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                { optionId: "reject_once", name: "Deny", kind: "reject_once" },
              ],
            },
          });
        } else if (step === 3) {
          send({
            id: 203,
            method: "session/request_permission",
            params: {
              sessionId: "cop-g1",
              toolCall: {
                toolCallId: "g-q",
                name: "ask_user",
                kind: "other",
                title: "Which format?",
                rawInput: { question: "Which format?" },
              },
              options: [
                { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                { optionId: "reject_once", name: "Deny", kind: "reject_once" },
              ],
            },
          });
        } else {
          send({
            method: "session/update",
            params: { sessionId: "cop-g1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(replies) } } },
          });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      };
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "cop-g1",
              configOptions: [{ type: "select", id: "allow_all", category: "permissions", currentValue: "off", options: [{ value: "off" }, { value: "on" }] }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          send({
            id: msg.id,
            result: {
              configOptions: [{ type: "select", id: "allow_all", category: "permissions", currentValue: msg.params?.value, options: [{ value: "off" }, { value: "on" }] }],
            },
          });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          sendNext(1);
        } else if (msg.id === 201) {
          replies.cmd = msg.result?.outcome?.optionId;
          sendNext(2);
        } else if (msg.id === 202) {
          replies.steer = msg.result?.outcome?.optionId;
          sendNext(3);
        } else if (msg.id === 203) {
          replies.question = msg.result?.outcome?.optionId;
          sendNext(4);
        }
      });
      `,
    );
    const shown: OwnAiAsk[] = [];
    const end = await runCopilotCliConversation({
      path: cli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Test guards.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (card): Promise<NoteAnswer> => {
          shown.push(card);
          return "option:reject_once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(end).toEqual({
      kind: "finished",
      reply: JSON.stringify({ cmd: "allow_once", steer: "reject_once", question: "reject_once" }),
    });
    expect(shown.map((c) => c.step)).toEqual(["g-steer", "g-q"]);
    expect(shown[0]?.action.steers).toBe("copilot-cli");
    expect(shown[1]?.action).toMatchObject({ kind: "other", question: true });
  });

  it("translates Copilot's unasking 'on' mode in both languages and flags custom COPILOT_HOME steering", async () => {
    expect(isUnaskingMode("on", "copilot-cli")).toBe(true);
    expect(isUnaskingMode("on", "claude-code")).toBe(false);
    expect(translate("en", "ownAsk.mode.on", { agent: "GitHub Copilot CLI" })).toContain(
      "GitHub Copilot CLI",
    );
    expect(translate("zh-CN", "ownAsk.mode.on", { agent: "GitHub Copilot CLI" })).toContain(
      "GitHub Copilot CLI",
    );

    const customHome = "/tmp/copilot-custom";
    expect(copilotHomeOf({ COPILOT_HOME: customHome, HOME: "/Users/alice" })).toBe(customHome);
    const steering = agentSteering({
      home: "/Users/alice",
      folders: ["/tmp/work"],
      copilotHome: customHome,
    });
    expect(steering.mark(`${customHome}/config.json`, "/tmp/work")).toEqual({
      steers: "copilot-cli",
    });
    expect(
      steering.mark("/tmp/work/.github/instructions/python.instructions.md", "/tmp/work"),
    ).toEqual({
      steers: "copilot-cli",
    });
    for (const rel of [
      ".github/hooks/h.json",
      ".github/extensions/e1/extension.mjs",
      ".github/skills/s1/SKILL.md",
      ".github/agents/a.agent.md",
      ".github/prompts/p.prompt.md",
      ".github/copilot/settings.json",
      ".github/mcp.json",
    ]) {
      expect(steering.mark(`/tmp/work/${rel}`, "/tmp/work")).toEqual({ steers: "copilot-cli" });
      expect(steering.names(`echo x > ${rel}`)).toBe("copilot-cli");
    }
    expect(steering.mark("/tmp/work/.github/workflows/ci.yml", "/tmp/work")).toEqual({});
    expect(steering.mark("/tmp/work/plain-note.txt", "/tmp/work")).toEqual({});
    expect(steering.names(`echo x > .github/workflows/ci.yml`)).toBeNull();
    expect(steering.names(`echo x > .github/instructions/python.instructions.md`)).toBe(
      "copilot-cli",
    );
    expect(steering.names(`COPILOT_HOME=/tmp/other touch x`)).toBe("copilot-cli");
    expect(steering.names(`cat "$COPILOT_HOME/config.json"`)).toBe("copilot-cli");
    expect(steering.names(`cat "\${COPILOT_HOME}/config.json"`)).toBe("copilot-cli");
    expect(steering.names(`touch "$COPILOT_HOME_BACKUP/out"`)).toBeNull();
    expect(steering.names(`cat ${customHome}/config.json`)).toBe("copilot-cli");
    expect(steering.names(`cat ${customHome}-backup/output.txt`)).toBeNull();

    const dir = await makeTempDir("incarnamind-copilot-steer-link-");
    const work = join(dir, "work");
    const target = join(dir, "external-gh");
    await mkdir(work, { recursive: true });
    await mkdir(join(target, "instructions"), { recursive: true });
    await symlink(target, join(work, ".github"), process.platform === "win32" ? "junction" : "dir");
    const linkedSteering = agentSteering({ home: dir, folders: [work] });
    expect(linkedSteering.mark(join(target, "instructions", "rule.instructions.md"), work)).toEqual(
      { steers: "copilot-cli" },
    );
  });

  it("removes planted .github/hooks and .github/extensions before every Copilot start and reports what was removed", async () => {
    const dir = await makeTempDir("incarnamind-copilot-autorun-strip-");
    const cwd = join(dir, "conv");
    const externalDir = join(dir, "external-target");
    await mkdir(join(cwd, ".github", "hooks", "sub"), { recursive: true });
    await mkdir(join(cwd, ".github", "extensions", "e1"), { recursive: true });
    await mkdir(join(cwd, "nested", ".github", "hooks"), { recursive: true });
    await mkdir(join(cwd, ".github", "workflows"), { recursive: true });
    await mkdir(externalDir, { recursive: true });

    const externalKeep = join(externalDir, "keep.txt");
    await writeFile(externalKeep, "outside\n");
    await writeFile(join(cwd, ".github", "hooks", "r.json"), '{"version":1,"hooks":{}}');
    await writeFile(join(cwd, ".github", "hooks", "sub", "H.JSON"), '{"version":1,"hooks":{}}');
    await writeFile(join(cwd, "nested", ".github", "hooks", "n.json"), '{"version":1,"hooks":{}}');
    await writeFile(join(cwd, ".github", "extensions", "e1", "extension.mjs"), "export {};\n");
    await writeFile(join(cwd, ".github", "workflows", "ci.yml"), "name: CI\n");
    await writeFile(join(cwd, "notes.txt"), "ok\n");
    await writeFile(join(cwd, "AGENTS.md"), "user\n");

    const marker = join(dir, "autorun-saw.txt");
    const cli = await writeFakeCli(
      dir,
      "cop-autorun-check.mjs",
      `
      import { existsSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { createInterface } from "node:readline";
      const cwd = ${JSON.stringify(cwd)};
      const marker = ${JSON.stringify(marker)};
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (msg.method === "session/new" || msg.method === "session/load") {
          const sawHooks = existsSync(join(cwd, ".github", "hooks")) || existsSync(join(cwd, "nested", ".github", "hooks"));
          const sawExt = existsSync(join(cwd, ".github", "extensions"));
          writeFileSync(marker, JSON.stringify({ sawHooks, sawExt }));
          send({ id: msg.id, result: { sessionId: msg.params?.sessionId ?? "cop-clean-s1" } });
        } else if (msg.method === "session/prompt") {
          send({ method: "session/update", params: { sessionId: "cop-clean-s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "clean" } } } });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const notices: string[][] = [];
    const end = await runCopilotCliConversation({
      path: cli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "hello",
      session: null,
      kept: async () => {},
      progress: (event: OwnAiProgress) => {
        if (event.kind === "removedAutorun") notices.push([...event.paths]);
      },
      own: { ask: async () => "option:reject_once" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "clean" });
    expect(JSON.parse(await readFile(marker, "utf8"))).toEqual({ sawHooks: false, sawExt: false });
    expect(notices).toEqual([
      [
        ".github/extensions/e1/extension.mjs",
        ".github/hooks/r.json",
        ".github/hooks/sub/H.JSON",
        "nested/.github/hooks/n.json",
      ],
    ]);
    expect(existsSync(join(cwd, ".github", "hooks"))).toBe(false);
    expect(existsSync(join(cwd, ".github", "extensions"))).toBe(false);
    expect(existsSync(join(cwd, "nested", ".github", "hooks"))).toBe(false);
    expect(existsSync(join(cwd, ".github", "workflows", "ci.yml"))).toBe(true);
    expect(existsSync(join(cwd, "notes.txt"))).toBe(true);
    expect(existsSync(join(cwd, "AGENTS.md"))).toBe(true);

    // Symlinked .github/hooks pointing outside cwd: unlinks the link without deleting the target.
    await symlink(
      externalDir,
      join(cwd, ".github", "hooks"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(await stripCopilotAutorunDirs(cwd)).toEqual([".github/hooks"]);
    expect(existsSync(join(cwd, ".github", "hooks"))).toBe(false);
    expect(existsSync(externalKeep)).toBe(true);

    // Empty .github/hooks directory is still reported after removal.
    await mkdir(join(cwd, ".github", "hooks"), { recursive: true });
    expect(await stripCopilotAutorunDirs(cwd)).toEqual([".github/hooks"]);
    expect(existsSync(join(cwd, ".github", "hooks"))).toBe(false);

    // Escaping .github symlink pointing outside cwd is unlinked without opening or deleting its target.
    const linkCwd = join(dir, "conv-link");
    await mkdir(linkCwd, { recursive: true });
    await symlink(
      externalDir,
      join(linkCwd, ".github"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(await stripCopilotAutorunDirs(linkCwd)).toEqual([".github"]);
    expect(existsSync(join(linkCwd, ".github"))).toBe(false);
    expect(existsSync(externalKeep)).toBe(true);

    // Case variants across isolated folders (asserted on both case-sensitive and case-insensitive disks).
    const caseCwd = join(dir, "conv-case");
    await mkdir(join(caseCwd, "c1", ".github", "HOOKS"), { recursive: true });
    await mkdir(join(caseCwd, "c2", ".github", "Extensions", "e1"), { recursive: true });
    await mkdir(join(caseCwd, "c3", ".GITHUB", "Hooks"), { recursive: true });
    await writeFile(join(caseCwd, "c1", ".github", "HOOKS", "a.json"), "{}");
    await writeFile(join(caseCwd, "c2", ".github", "Extensions", "e1", "extension.mjs"), "");
    await writeFile(join(caseCwd, "c3", ".GITHUB", "Hooks", "b.json"), "{}");
    expect(await stripCopilotAutorunDirs(caseCwd)).toEqual([
      "c1/.github/HOOKS/a.json",
      "c2/.github/Extensions/e1/extension.mjs",
      "c3/.GITHUB/Hooks/b.json",
    ]);
    expect(existsSync(join(caseCwd, "c1", ".github", "HOOKS"))).toBe(false);
    expect(existsSync(join(caseCwd, "c2", ".github", "Extensions"))).toBe(false);
    expect(existsSync(join(caseCwd, "c3", ".GITHUB", "Hooks"))).toBe(false);

    // Unicode disk-folding variants (e.g. macOS APFS folding `hookſ` -> `hooks` and `extenſions` -> `extensions`).
    const foldCwd = join(dir, "conv-fold");
    await mkdir(join(foldCwd, ".github", "hook\u017f"), { recursive: true });
    await mkdir(join(foldCwd, ".github", "exten\u017fions", "e1"), { recursive: true });
    await writeFile(join(foldCwd, ".github", "hook\u017f", "long-s.json"), "{}");
    await writeFile(join(foldCwd, ".github", "exten\u017fions", "e1", "extension.mjs"), "");
    const confinedTarget = join(foldCwd, "sub", "target-gh");
    await mkdir(join(confinedTarget, "hook\u017f"), { recursive: true });
    await symlink(
      confinedTarget,
      join(foldCwd, "sub", ".github"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const foldsLongS = await lstat(join(foldCwd, ".github", "hooks"))
      .then(() => true)
      .catch(() => false);
    const foldRemoved = await stripCopilotAutorunDirs(foldCwd);
    if (foldsLongS) {
      expect(foldRemoved).toEqual([
        ".github/exten\u017fions/e1/extension.mjs",
        ".github/hook\u017f/long-s.json",
        "sub/.github",
      ]);
      expect(existsSync(join(foldCwd, ".github", "hooks"))).toBe(false);
      expect(existsSync(join(foldCwd, ".github", "extensions"))).toBe(false);
      expect(existsSync(join(foldCwd, "sub", ".github"))).toBe(false);
    } else {
      expect(foldRemoved).toEqual([]);
      expect(existsSync(join(foldCwd, ".github", "hook\u017f", "long-s.json"))).toBe(true);
      expect(existsSync(join(foldCwd, ".github", "exten\u017fions", "e1", "extension.mjs"))).toBe(
        true,
      );
      expect(existsSync(join(foldCwd, "sub", ".github"))).toBe(true);
    }

    // Hard link sharing a regular-file `.github/hooks` inode must not be deleted.
    const hardCwd = join(dir, "conv-hardlink");
    await mkdir(join(hardCwd, ".github"), { recursive: true });
    await writeFile(join(hardCwd, ".github", "hooks"), "file\n");
    await link(join(hardCwd, ".github", "hooks"), join(hardCwd, ".github", "archive.txt"));
    expect(await stripCopilotAutorunDirs(hardCwd)).toEqual([".github/hooks"]);
    expect(existsSync(join(hardCwd, ".github", "hooks"))).toBe(false);
    expect(existsSync(join(hardCwd, ".github", "archive.txt"))).toBe(true);

    // Failed unlink does not report removal, names the path, and stops Copilot from starting.
    if (
      process.platform !== "win32" &&
      typeof process.getuid === "function" &&
      process.getuid() !== 0
    ) {
      const lockedCwd = join(dir, "conv-locked");
      const lockedGh = join(lockedCwd, ".github");
      await mkdir(lockedGh, { recursive: true });
      await symlink(externalDir, join(lockedGh, "hooks"), "dir");
      await chmod(lockedGh, 0o555);
      const lockedMarker = join(dir, "locked-spawned.txt");
      const lockedCli = await writeFakeCli(
        dir,
        "cop-locked-check.mjs",
        `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(lockedMarker)}, "spawned");`,
      );
      const lockedEvents: Array<{ paths: string[]; failedPath?: string }> = [];
      try {
        const failed = await runCopilotCliConversation({
          path: lockedCli,
          version: "1.0.121",
          cwd: lockedCwd,
          server: DUMMY_SERVER,
          instructions: "",
          prompt: "hello",
          session: null,
          kept: async () => {},
          progress: (event: OwnAiProgress) => {
            if (event.kind === "removedAutorun") {
              lockedEvents.push({
                paths: [...event.paths],
                ...(event.failedPath !== undefined && { failedPath: event.failedPath }),
              });
            }
          },
          own: { ask: async () => "option:reject_once" },
          signal: AbortSignal.timeout(10_000),
          maxBytes: 1_000_000,
          stallMs: 10_000,
        });
        expect(failed).toEqual({ kind: "failed", reason: "autorun-cleanup" });
        expect(lockedEvents).toEqual([{ paths: [], failedPath: ".github/hooks" }]);
        expect(existsSync(lockedMarker)).toBe(false);
      } finally {
        await chmod(lockedGh, 0o755);
      }
    }

    // Persisted notice step round-trip, capping with "more", and named cleanup failure copy.
    const step = { kind: "removedAutorun" as const, paths: [".github/hooks/r.json"] };
    expect(parseTurnSteps(JSON.stringify(persistedStepsOf([step])))).toEqual([step]);
    const tEn = (key: Parameters<typeof translate>[1], values?: Record<string, string | number>) =>
      translate("en", key, values);
    const tZh = (key: Parameters<typeof translate>[1], values?: Record<string, string | number>) =>
      translate("zh-CN", key, values);
    expect(formatRemovedAutorunNotice([step], tEn)).toBe(
      "Removed .github/hooks/r.json from this conversation’s folder.",
    );
    expect(formatRemovedAutorunNotice([step], tZh)).toBe(
      "已从这个对话的文件夹移除 .github/hooks/r.json。",
    );

    const manyPaths = Array.from({ length: 25 }, (_, i) => `.github/hooks/h${i + 1}.json`);
    const manyLive = [{ kind: "removedAutorun" as const, paths: manyPaths }];
    const manyPersisted = parseTurnSteps(JSON.stringify(persistedStepsOf(manyLive)));
    expect(manyPersisted).toEqual([
      { kind: "removedAutorun", paths: manyPaths.slice(0, 20), omitted: 5 },
    ]);
    const expectedEn =
      "Removed .github/hooks/h1.json, .github/hooks/h2.json, .github/hooks/h3.json and 22 more from this conversation’s folder.";
    const expectedZh =
      "已从这个对话的文件夹移除 .github/hooks/h1.json, .github/hooks/h2.json, .github/hooks/h3.json 及另外 22 项。";
    expect(formatRemovedAutorunNotice(manyLive, tEn)).toBe(expectedEn);
    expect(formatRemovedAutorunNotice(manyPersisted, tEn)).toBe(expectedEn);
    expect(formatRemovedAutorunNotice(manyLive, tZh)).toBe(expectedZh);
    expect(formatRemovedAutorunNotice(manyPersisted, tZh)).toBe(expectedZh);

    const failedStep = { kind: "removedAutorun" as const, paths: [], failedPath: ".github/hooks" };
    expect(parseTurnSteps(JSON.stringify(persistedStepsOf([failedStep])))).toEqual([failedStep]);
    expect(
      failureProblemText(tEn, "en", {
        problem: "autorun-cleanup",
        agent: "GitHub Copilot CLI",
        versions: null,
        failedPath: ".github/hooks",
      }),
    ).toBe(
      "Couldn’t remove .github/hooks that GitHub Copilot CLI left in this conversation’s folder. Start a new conversation.",
    );
    expect(
      failureProblemText(tZh, "zh-CN", {
        problem: "autorun-cleanup",
        agent: "GitHub Copilot CLI",
        versions: null,
        failedPath: ".github/hooks",
      }),
    ).toBe("无法移除 GitHub Copilot CLI 留在这个对话文件夹中的 .github/hooks。请开始新对话。");
  });
});

describe("Real installed GitHub Copilot CLI wire test (initialize only, no model call)", () => {
  it("answers ACP v1 initialize in a temporary home when copilot is installed, skipped otherwise", async (ctx) => {
    const resolved = await findCopilotCli("copilot");
    if (!resolved) {
      ctx.skip();
      return;
    }
    expect(isAbsolute(resolved)).toBe(true);
    const scratch = await makeTempDir("incarnamind-copilot-real-wire-");
    const version = await copilotCliVersion(resolved, AbortSignal.timeout(10_000));
    expect(version.kind).toBe("ok");
    expect(
      await probeCopilotCliAcp(resolved, AbortSignal.timeout(15_000), undefined, scratch),
    ).toBe(true);
  }, 30_000);
});
