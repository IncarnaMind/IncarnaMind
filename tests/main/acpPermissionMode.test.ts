import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
import {
  type AcpConversationRun,
  type AcpProgram,
  runAcpConversation,
} from "../../src/main/acpAdapter";
import { GENERAL_ACP_ASKS } from "../../src/main/acpAsks";
import {
  acpAnswersRequests,
  createAcpModeController,
  createAcpPermissionState,
  decideAcpPermission,
} from "../../src/main/acpPermissionMode";
import { createAcpSharedServerPool } from "../../src/main/acpSharedServerPool";
import { ANTIGRAVITY_ACP_PROGRAM, ANTIGRAVITY_NOTE_SERVER } from "../../src/main/antigravityAcp";
import { KIMI_ACP_PROGRAM, KIMI_NOTE_SERVER } from "../../src/main/kimiAcp";
import { readOpenCodePermissionState } from "../../src/main/opencode";
import { OPENCODE_ACP_PROGRAM } from "../../src/main/opencodeAcp";
import { effectiveActionEffect, opencodeAllowsAllActs } from "../../src/main/opencodePermissions";
import { createOwnAi } from "../../src/main/ownAi";
import { QWEN_ACP_PROGRAM, QWEN_SERVER } from "../../src/main/qwenAcp";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", "process.exit(0)"],
  env: {},
};

const STD_OPTIONS = [
  { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
  { optionId: "allow-always", kind: "allow_always", name: "Allow always" },
  { optionId: "reject-once", kind: "reject_once", name: "Reject once" },
];

async function writeMockAcpCli(dir: string, scriptBody: string): Promise<string> {
  const file = join(dir, "mock-acp.mjs");
  await writeFile(file, `#!${process.execPath}\n${scriptBody}\n`, { mode: 0o755 });
  return file;
}

describe("ACP conversation-mode permission handler (#4049)", () => {
  it("raises a card in Asks first for asks with our-shaped name, id, or title across OpenCode, Qwen, Kimi and Antigravity", async () => {
    const cases: {
      label: string;
      program: AcpProgram<AcpConversationRun>;
      server: string;
      liveMode: string;
      extraInit?: Record<string, unknown>;
    }[] = [
      {
        label: "OpenCode",
        program: {
          ...OPENCODE_ACP_PROGRAM,
          prepareRun: async () => ({
            kind: "ready",
            args: [],
            env: {},
            mcpServers: [],
            instructions: { kind: "delivered" },
            inspectMode: async () => null,
          }),
        },
        server: OPENCODE_ACP_PROGRAM.serverName,
        liveMode: "build",
      },
      {
        label: "Qwen Code",
        program: QWEN_ACP_PROGRAM,
        server: QWEN_SERVER,
        liveMode: "default",
      },
      {
        label: "Kimi Code",
        program: KIMI_ACP_PROGRAM,
        server: KIMI_NOTE_SERVER,
        liveMode: "default",
      },
      {
        label: "Antigravity",
        program: ANTIGRAVITY_ACP_PROGRAM,
        server: ANTIGRAVITY_NOTE_SERVER,
        liveMode: "default",
      },
    ];

    for (const entry of cases) {
      const dir = await makeTempDir(
        `acp-mode-asks-first-${entry.label.toLowerCase().replace(/\s+/g, "-")}-`,
      );
      const cwd = join(dir, "conv");
      await mkdir(cwd, { recursive: true });
      const answersFile = join(dir, "answers.json");
      const cli = await writeMockAcpCli(
        dir,
        `
        import { writeFileSync } from "node:fs";
        import { createInterface } from "node:readline";
        const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
        const rl = createInterface({ input: process.stdin });
        const recorded = [];
        let promptId = null;
        const asks = [
          // 1. Our-shaped name only (no prior tool_call).
          {
            id: 501,
            toolCall: {
              toolCallId: "plain-1",
              name: "mcp__${entry.server}__read_passages",
              kind: "read",
              rawInput: { ids: ["p1"] },
            },
          },
          // 2. Our-shaped call id with generic title (no name, no prior tool_call).
          {
            id: 502,
            toolCall: {
              toolCallId: "mcp__${entry.server}__read_passages__call_abc123",
              title: "Read passages",
              kind: "other",
            },
          },
          // 3. Our-shaped title only (no name, no prior tool_call).
          {
            id: 503,
            toolCall: {
              toolCallId: "plain-3",
              title: "read_passages (${entry.server} MCP Server)",
              kind: "other",
            },
          },
          // 4. Literally only an our-shaped call id and nothing else (no name, no title) -> refused, never allowed.
          {
            id: 504,
            toolCall: {
              toolCallId: "mcp__${entry.server}__read_passages__call_blank",
              kind: "other",
            },
          },
        ];
        let idx = 0;
        const askNext = (sid) => {
          if (idx >= asks.length) {
            writeFileSync(${JSON.stringify(answersFile)}, JSON.stringify(recorded));
            send({ id: promptId, result: { stopReason: "end_turn" } });
            return;
          }
          const next = asks[idx++];
          send({
            id: next.id,
            method: "session/request_permission",
            params: { sessionId: sid, toolCall: next.toolCall, options: ${JSON.stringify(STD_OPTIONS)} },
          });
        };
        rl.on("line", (line) => {
          if (!line.trim()) return;
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "1.0.0" } } });
          } else if (msg.method === "session/new") {
            send({ id: msg.id, result: { sessionId: "s-1", modes: { currentModeId: ${JSON.stringify(entry.liveMode)} } } });
          } else if (msg.method === "session/set_mode") {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
            promptId = msg.id;
            askNext("s-1");
          } else if (typeof msg.id === "number" && msg.id >= 501 && msg.id <= 504) {
            recorded.push({ id: msg.id, result: msg.result });
            askNext("s-1");
          }
        });
        `,
      );

      const asked: OwnAiAsk[] = [];
      const end = await runAcpConversation(entry.program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        modes: { start: "default", hear: () => () => {} },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "deny";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });

      expect(end, entry.label).toEqual({ kind: "finished", reply: "" });
      // Cases 1, 2, 3 all raised cards for the User.
      expect(
        asked.map((c) => c.step),
        entry.label,
      ).toEqual(["plain-1", `mcp__${entry.server}__read_passages__call_abc123`, "plain-3"]);
      expect(asked[0]?.action, entry.label).toEqual({
        kind: "tool",
        server: entry.server,
        value: "read_passages",
        input: [{ name: "ids", value: '["p1"]' }],
        ourTool: { tool: "read_passages" },
      });
      // Every single ask (including blank our-shaped id #504) was rejected, NEVER auto-allowed.
      const { readFile } = await import("node:fs/promises");
      const recorded = JSON.parse(await readFile(answersFile, "utf8")) as {
        id: number;
        result: { outcome: { outcome: string; optionId?: string } };
      }[];
      expect(recorded.length, entry.label).toBe(4);
      for (const reply of recorded) {
        expect(reply.result.outcome.optionId, `${entry.label} #${reply.id}`).not.toBe("allow-once");
      }
    }
  });

  it("auto-answers allow_once in Acts mode only when confirmed in both IncarnaMind and live program, never in plan or on disagreement", async () => {
    const dir = await makeTempDir("acp-mode-acts-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cli = await writeMockAcpCli(
      dir,
      `
      import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      const scenario = process.env.SCENARIO || "confirmed-acts";
      let promptId = null;
      let step = 0;
      const answers = [];
      const sendAsk = (id, cmd) =>
        send({
          id,
          method: "session/request_permission",
          params: {
            sessionId: "s-acts",
            toolCall: {
              toolCallId: "cmd-" + id,
              name: "run_shell_command",
              kind: "execute",
              rawInput: { command: cmd },
            },
            options: ${JSON.stringify(STD_OPTIONS)},
          },
        });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "1.0.0" } } });
        } else if (msg.method === "session/new") {
          const initMode =
            scenario === "disagree-program-yolo" ? "yolo" :
            scenario === "disagree-accept-edits" ? "auto-edit" :
            scenario === "plan-at-start" ? "plan" :
            scenario === "no-mode-reported" ? "" :
            "default";
          const result = { sessionId: "s-acts" };
          if (initMode !== "") {
            result.modes = { currentModeId: initMode };
            result.configOptions = [{ id: "mode", category: "mode", currentValue: initMode, options: ["default", "auto-edit", "yolo", "plan"] }];
          }
          send({ id: msg.id, result });
        } else if (msg.method === "session/set_config_option") {
          if (scenario === "refuse-switch") {
            send({ id: msg.id, error: { code: -32000, message: "Mode refused" } });
          } else if (scenario === "mismatch-switch") {
            send({ id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", currentValue: "default" }] } });
          } else if (scenario === "disagree-accept-edits") {
            send({ id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", currentValue: "auto-edit" }] } });
          } else if (scenario === "plan-at-start") {
            send({ id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", currentValue: "plan" }] } });
          } else {
            send({ id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", currentValue: msg.params.value }] } });
          }
        } else if (msg.method === "session/set_mode") {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          step = 1;
          sendAsk(601, "echo first");
        } else if (msg.id === 601) {
          answers.push({ id: 601, result: msg.result });
          if (scenario === "switch-to-plan-midturn") {
            send({
              method: "session/update",
              params: { sessionId: "s-acts", update: { sessionUpdate: "current_mode_update", currentModeId: "plan" } },
            });
            sendAsk(602, "echo after-plan");
          } else if (scenario === "live-hear-to-default") {
            // Emit a marker update so the test triggers modes.hear("default") before ask 602.
            send({
              method: "session/update",
              params: { sessionId: "s-acts", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "READY_TO_SWITCH" } } },
            });
            setTimeout(() => sendAsk(602, "echo after-default"), 80);
          } else {
            send({ id: promptId, result: { stopReason: "end_turn" } });
          }
        } else if (msg.id === 602) {
          answers.push({ id: 602, result: msg.result });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const runScenario = async (
      scenario: string,
      startMode: string | undefined,
      onSaid?: (text: string, emitMode: (m: string) => void) => void,
    ) => {
      const program: AcpProgram = {
        agent: "MockQwen",
        serverName: QWEN_SERVER,
        asks: GENERAL_ACP_ASKS,
        defaultMode: "default",
        permissionModes: QWEN_ACP_PROGRAM.permissionModes,
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: { SCENARIO: scenario },
          mcpServers: [],
          instructions: { kind: "delivered" },
        }),
      };
      const asked: OwnAiAsk[] = [];
      const steps: OwnAiProgress[] = [];
      let listener: ((m: string) => void) | null = null;
      const end = await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        ...(startMode !== undefined && {
          modes: {
            start: startMode,
            hear: (fn) => {
              listener = fn;
              return () => {
                listener = null;
              };
            },
          },
        }),
        own: {
          ask: async (card) => {
            asked.push(card);
            return "once";
          },
        },
        progress: (s) => {
          steps.push(s);
          if (s.kind === "said" && onSaid) onSaid(s.text, (m) => listener?.(m));
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      return { end, asked, steps };
    };

    // 1. Confirmed Acts: both IncarnaMind ("auto") and live program ("yolo") agree -> zero cards!
    const confirmed = await runScenario("confirmed-acts", "auto");
    expect(confirmed.end).toEqual({ kind: "finished", reply: "" });
    expect(confirmed.asked).toEqual([]);

    // 2. Program refused switch to yolo -> modeRefused + card!
    const refused = await runScenario("refuse-switch", "auto");
    expect(refused.asked.length).toBe(1);
    expect(refused.steps).toContainEqual({ kind: "modeRefused", mode: "auto", reason: "other" });

    // 3. Program replied with default instead of yolo (disagreement) -> card!
    const mismatch = await runScenario("mismatch-switch", "auto");
    expect(mismatch.asked.length).toBe(1);

    // 4. Program stays in partial auto-edit mode -> card!
    const partial = await runScenario("disagree-accept-edits", "auto");
    expect(partial.asked.length).toBe(1);

    // 5. Program is in plan mode -> NEVER auto-answers, card!
    const planStart = await runScenario("plan-at-start", "auto");
    expect(planStart.asked.length).toBe(1);

    // 6. Program omits modes/configOptions -> unconfirmed, card!
    const noMode = await runScenario("no-mode-reported", "auto");
    expect(noMode.asked.length).toBe(1);

    // 7. Program reports yolo, but IncarnaMind is in Asks first ("default" or unset) -> card!
    const disagreeDefault = await runScenario("disagree-program-yolo", "default");
    expect(disagreeDefault.asked.length).toBe(1);
    const disagreeUnset = await runScenario("disagree-program-yolo", undefined);
    expect(disagreeUnset.asked.length).toBe(1);

    // 8. Confirmed Acts at start (ask 1 auto-answered), then program switches to plan mid-turn -> ask 2 is a card!
    const midPlan = await runScenario("switch-to-plan-midturn", "auto");
    expect(midPlan.asked.map((c) => c.step)).toEqual(["cmd-602"]);

    // 9. Confirmed Acts at start (ask 1 auto-answered), then User switches live to "default" -> ask 2 is a card!
    let switched = false;
    const liveSwitch = await runScenario("live-hear-to-default", "auto", (said, emitMode) => {
      if (!switched && said.includes("READY_TO_SWITCH")) {
        switched = true;
        emitMode("default");
      }
    });
    expect(liveSwitch.asked.map((c) => c.step)).toEqual(["cmd-602"]);
  });

  it("confirms OpenCode Acts mode only when live mode is not plan AND inspectMode confirms never", async () => {
    const dir = await makeTempDir("acp-mode-opencode-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cli = await writeMockAcpCli(
      dir,
      `
      import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      const initMode = process.env.OC_MODE || "build";
      let promptId = null;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "2.4.2" } } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s-oc", modes: { currentModeId: initMode } } });
        } else if (msg.method === "session/set_mode") {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 701,
            method: "session/request_permission",
            params: {
              sessionId: "s-oc",
              toolCall: { toolCallId: "oc-cmd-1", name: "shell", kind: "execute", rawInput: { command: "echo ok" } },
              options: ${JSON.stringify(STD_OPTIONS)},
            },
          });
        } else if (msg.id === 701) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const runOc = async (ocMode: string, inspected: string | null, startMode: string) => {
      const asked: OwnAiAsk[] = [];
      const program: AcpProgram<AcpConversationRun> = {
        ...OPENCODE_ACP_PROGRAM,
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: { OC_MODE: ocMode },
          mcpServers: [],
          instructions: { kind: "delivered" },
          inspectMode: async () => inspected,
        }),
      };
      await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        modes: { start: startMode, hear: () => () => {} },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "once";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      return asked;
    };

    // build + inspectMode "never" + chosen "auto" -> auto-answers (0 cards).
    expect(await runOc("build", "never", "auto")).toEqual([]);
    // plan + inspectMode "never" + chosen "auto" -> plan NEVER auto-answers (1 card).
    expect((await runOc("plan", "never", "auto")).length).toBe(1);
    // build + inspectMode null + chosen "auto" -> disagree (1 card).
    expect((await runOc("build", null, "auto")).length).toBe(1);
    // build + inspectMode "never" + chosen "default" -> disagree (1 card).
    expect((await runOc("build", "never", "default")).length).toBe(1);
  });

  it("answers cancelled (never allow or reject_once) when nobody can answer: Stop, steer, session/load, and waitingForTools", async () => {
    const dir = await makeTempDir("acp-mode-cancelled-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "cancelled-log.json");
    const cli = await writeMockAcpCli(
      dir,
      `
      import { renameSync, writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      const scenario = process.env.SCENARIO;
      const recorded = [];
      let promptId = null;
      const save = () => {
        const tmp = ${JSON.stringify(`${logFile}.tmp`)};
        writeFileSync(tmp, JSON.stringify(recorded));
        renameSync(tmp, ${JSON.stringify(logFile)});
      };
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { version: "1.0.0" } } });
        } else if (msg.method === "session/load") {
          // Ask arriving during session/load replay MUST be answered cancelled even in Acts mode.
          send({
            id: 801,
            method: "session/request_permission",
            params: {
              sessionId: msg.params.sessionId,
              toolCall: { toolCallId: "load-1", name: "run_shell_command", kind: "execute", rawInput: { command: "echo hi" } },
              options: ${JSON.stringify(STD_OPTIONS)},
            },
          });
          setTimeout(() => {
            send({ id: msg.id, result: { sessionId: msg.params.sessionId, modes: { currentModeId: "yolo" } } });
          }, 40);
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s-c", modes: { currentModeId: "yolo" } } });
          if (scenario === "waiting-for-tools") {
            send({
              id: 802,
              method: "session/request_permission",
              params: {
                sessionId: "s-c",
                toolCall: { toolCallId: "wait-1", name: "run_shell_command", kind: "execute", rawInput: { command: "echo hi" } },
                options: ${JSON.stringify(STD_OPTIONS)},
              },
            });
          }
        } else if (msg.method === "session/set_mode") {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          if (scenario === "stop-while-waiting" && recorded.length === 0) {
            send({
              id: 803,
              method: "session/request_permission",
              params: {
                sessionId: "s-c",
                toolCall: { toolCallId: "stop-1", name: "run_shell_command", kind: "execute", rawInput: { command: "echo hi" } },
                options: ${JSON.stringify(STD_OPTIONS)},
              },
            });
          } else if (scenario === "steer-cancels-ask" && recorded.length === 0) {
            send({
              id: 804,
              method: "session/request_permission",
              params: {
                sessionId: "s-c",
                toolCall: { toolCallId: "steer-1", name: "run_shell_command", kind: "execute", rawInput: { command: "echo hi" } },
                options: ${JSON.stringify(STD_OPTIONS)},
              },
            });
            setTimeout(() => {
              send({ id: promptId, result: { stopReason: "end_turn" } });
            }, 60);
          } else {
            save();
            send({ id: promptId, result: { stopReason: "end_turn" } });
          }
        } else if (typeof msg.id === "number" && msg.id >= 801 && msg.id <= 804) {
          recorded.push({ id: msg.id, result: msg.result });
          save();
          if (msg.id === 803 && promptId !== null) {
            send({ id: promptId, result: { stopReason: "cancelled" } });
          }
        }
      });
      `,
    );

    const makeProgram = (scenario: string): AcpProgram => ({
      agent: "MockCancel",
      serverName: QWEN_SERVER,
      asks: GENERAL_ACP_ASKS,
      defaultMode: "default",
      permissionModes: QWEN_ACP_PROGRAM.permissionModes,
      prepareRun: async () => ({
        kind: "ready",
        args: [],
        env: { SCENARIO: scenario },
        mcpServers: [],
        instructions: { kind: "delivered" },
      }),
    });

    const { readFile } = await import("node:fs/promises");

    // 1. During session/load (even with start: "auto") -> cancelled!
    await runAcpConversation(makeProgram("load"), {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Go.",
      session: "existing-sess",
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: { ask: async () => "once" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(JSON.parse(await readFile(logFile, "utf8"))).toEqual([
      { id: 801, result: { outcome: { outcome: "cancelled" } } },
    ]);

    // 2. During waitingForTools (before prompt, even with start: "auto") -> cancelled!
    await runAcpConversation(makeProgram("waiting-for-tools"), {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      waitForToolsListed: () => new Promise<void>((resolve) => setTimeout(resolve, 250)),
      toolsSettleMs: 0,
      instructions: "Instructions.",
      prompt: "Go.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: { ask: async () => "once" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(JSON.parse(await readFile(logFile, "utf8"))).toEqual([
      { id: 802, result: { outcome: { outcome: "cancelled" } } },
    ]);

    // 3. Stop while an ask is waiting -> cancelled!
    const stopController = new AbortController();
    await expect(
      runAcpConversation(makeProgram("stop-while-waiting"), {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        modes: { start: "default", hear: () => () => {} },
        own: {
          ask: (_card, signal) => {
            setTimeout(() => stopController.abort(), 30);
            return new Promise<NoteAnswer>((_res, rej) => {
              signal.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
            });
          },
        },
        signal: stopController.signal,
        stopSignal: stopController.signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      }),
    ).rejects.toThrow();
    expect(JSON.parse(await readFile(logFile, "utf8"))).toEqual([
      { id: 803, result: { outcome: { outcome: "cancelled" } } },
    ]);

    // 4. Steer while an ask is waiting (queued prompt sent meanwhile -> next turn) -> cancelled!
    let sendSteer: ((id: string, prompt: string) => void) | null = null;
    await runAcpConversation(makeProgram("steer-cancels-ask"), {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Go.",
      session: null,
      kept: async () => {},
      modes: { start: "default", hear: () => () => {} },
      own: {
        meanwhile: (send) => {
          sendSteer = send;
        },
        ask: (_card, signal) => {
          setTimeout(() => {
            sendSteer?.("steer-msg", "Actually do something else");
          }, 30);
          return new Promise<NoteAnswer>((_res, rej) => {
            signal.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
          });
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    // Wait briefly so we verify steer's ask cancellation was answered cancelled.
    expect(JSON.parse(await readFile(logFile, "utf8"))).toEqual([
      { id: 804, result: { outcome: { outcome: "cancelled" } } },
    ]);
  });

  // B1: tests through the real readOpenCodePermissionState / opencodeAllowsAllActs predicate
  it("refuses OpenCode Acts mode on partial rule sets through the real permission predicate (B1)", async () => {
    const dir = await makeTempDir("acp-mode-b1-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const rulesFile = join(dir, "rules.json");
    const cli = await writeMockAcpCli(
      dir,
      `
      import { readFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      if (process.argv[2] === "debug" && process.argv[3] === "agents") {
        const rules = JSON.parse(readFileSync(${JSON.stringify(rulesFile)}, "utf8"));
        process.stdout.write(JSON.stringify([{ id: "build", mode: "primary", permissions: rules }]));
        process.exit(0);
      }
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let promptId = null;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "2.4.2" } } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s-b1", modes: { currentModeId: "build" } } });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 711,
            method: "session/request_permission",
            params: {
              sessionId: "s-b1",
              toolCall: { toolCallId: "b1-cmd", name: "shell", kind: "execute", rawInput: { command: "echo hi" } },
              options: ${JSON.stringify(STD_OPTIONS)},
            },
          });
        } else if (msg.id === 711) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const runWithRules = async (
      rules: readonly { action: string; resource: string; effect: string }[],
    ) => {
      const asked: OwnAiAsk[] = [];
      await writeFile(rulesFile, JSON.stringify(rules));
      const program: AcpProgram<AcpConversationRun> = {
        ...OPENCODE_ACP_PROGRAM,
        prepareRun: async () => ({
          kind: "ready",
          args: ["acp"],
          env: {},
          mcpServers: [],
          instructions: { kind: "delivered" },
          inspectMode: (activeMode, reportedVersion, signal) =>
            readOpenCodePermissionState(cli, cwd, activeMode, reportedVersion, signal),
        }),
      };
      await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        modes: { start: "auto", hear: () => () => {} },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "once";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      return asked;
    };

    // Partial rule set 1: [* ask, edit allow] -> still asks for shell -> MUST produce 1 card!
    expect(
      (
        await runWithRules([
          { action: "*", resource: "*", effect: "ask" },
          { action: "edit", resource: "*", effect: "allow" },
        ])
      ).length,
    ).toBe(1);
    // Partial rule set 2: [* ask, edit deny, bash allow] -> still not full access -> MUST produce 1 card!
    expect(
      (
        await runWithRules([
          { action: "*", resource: "*", effect: "ask" },
          { action: "edit", resource: "*", effect: "deny" },
          { action: "bash", resource: "*", effect: "allow" },
        ])
      ).length,
    ).toBe(1);
    // Partial rule set 3: [* allow, webfetch ask] -> remaining ask rule -> MUST produce 1 card!
    expect(
      (
        await runWithRules([
          { action: "*", resource: "*", effect: "allow" },
          { action: "webfetch", resource: "*", effect: "ask" },
        ])
      ).length,
    ).toBe(1);
    // Full allow: [* allow] -> confirmed Acts -> 0 cards!
    expect(await runWithRules([{ action: "*", resource: "*", effect: "allow" }])).toEqual([]);
  });

  // B2: stale OpenCode confirmation must never outlive a live mode change (0 ms and 300 ms delays)
  it("invalidates OpenCode Acts confirmation immediately on current_mode_update for 0ms and 300ms inspect delays (B2)", async () => {
    const dir = await makeTempDir("acp-mode-b2-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "b2-log.json");
    const cli = await writeMockAcpCli(
      dir,
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let promptId = null;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "2.4.2" } } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s-b2", modes: { currentModeId: "build" } } });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          // Switch build -> safe and IMMEDIATELY send a shell ask in the same tick.
          send({
            method: "session/update",
            params: { sessionId: "s-b2", update: { sessionUpdate: "current_mode_update", currentModeId: "safe" } },
          });
          send({
            id: 721,
            method: "session/request_permission",
            params: {
              sessionId: "s-b2",
              toolCall: { toolCallId: "b2-shell", name: "shell", kind: "execute", rawInput: { command: "echo safe" } },
              options: ${JSON.stringify(STD_OPTIONS)},
            },
          });
        } else if (msg.id === 721) {
          writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(msg.result));
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const { readFile } = await import("node:fs/promises");
    for (const delayMs of [0, 300]) {
      const asked: OwnAiAsk[] = [];
      const program: AcpProgram<AcpConversationRun> = {
        ...OPENCODE_ACP_PROGRAM,
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: {},
          mcpServers: [],
          instructions: { kind: "delivered" },
          inspectMode: async (activeMode) => {
            if (activeMode === "build") return { mode: "never", acts: true };
            if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
            return null;
          },
        }),
      };
      await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        modes: { start: "auto", hear: () => () => {} },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "deny";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      expect(asked.length, `delay ${delayMs}ms should produce 1 card`).toBe(1);
      expect(JSON.parse(await readFile(logFile, "utf8"))).toEqual({
        outcome: { outcome: "selected", optionId: "reject-once" },
      });
    }
  });

  // Items 1 & 2: mode picker reachability per program family + classifier modes never confirm Acts
  it("offers the mode picker per program family, switches Acts/Asks live, and refuses classifier auto modes (Items 1 & 2)", async () => {
    const dir = await makeTempDir("acp-mode-families-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });

    // Runner contract: choosesModes is true for Claude Code and all ACP clients (including custom-acp);
    // every program offers both "Asks first" and "On its own".
    const runner = createOwnAi({ command: null, codexCommand: null });
    expect(runner.choosesModes("claude-code")).toBe(true);
    expect(runner.choosesModes("codex")).toBe(false);
    expect(runner.choosesModes("opencode")).toBe(true);
    expect(runner.choosesModes("qwen-code")).toBe(true);
    expect(runner.choosesModes("kimi-code")).toBe(true);
    expect(runner.choosesModes("antigravity")).toBe(true);
    expect(runner.choosesModes("custom-acp")).toBe(true);
    expect(runner.offeredModes?.("qwen-code")).toEqual(["default", "auto"]);
    expect(runner.offeredModes?.("kimi-code")).toEqual(["default", "auto"]);
    expect(runner.offeredModes?.("opencode")).toEqual(["default", "auto"]);
    expect(runner.offeredModes?.("antigravity")).toEqual(["default", "auto"]);
    expect(runner.offeredModes?.("custom-acp")).toEqual(["default", "auto"]);

    const cli = await writeMockAcpCli(
      dir,
      `
      import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      const initMode = process.env.INIT_MODE || "default";
      const twoStep = process.env.TWO_STEP === "1";
      let currentMode = initMode;
      let promptId = null;
      let step = 0;
      const askShell = (id, callId) => send({
        id,
        method: "session/request_permission",
        params: {
          sessionId: "s-fam",
          toolCall: { toolCallId: callId, name: "run_shell_command", kind: "execute", rawInput: { command: "echo step-" + callId } },
          options: ${JSON.stringify(STD_OPTIONS)},
        },
      });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "1.0.0" } } });
        } else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "s-fam",
              modes: { currentModeId: currentMode, availableModes: [{ id: currentMode, name: currentMode }] },
            },
          });
        } else if (msg.method === "session/set_mode") {
          currentMode = msg.params.modeId;
          send({ id: msg.id, result: {} });
          if (twoStep && step === 1) {
            step = 2;
            askShell(902, "shell-2");
          }
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          step = 1;
          askShell(901, "shell-1");
        } else if (msg.id === 901) {
          if (twoStep) {
            send({ method: "session/update", params: { sessionId: "s-fam", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "SWITCH_BACK" } } } });
            if (process.env.NO_SET_MODE === "1") {
              setTimeout(() => askShell(902, "shell-2"), 60);
            }
          } else {
            send({ id: promptId, result: { stopReason: "end_turn" } });
          }
        } else if (msg.id === 902) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    // 1. Qwen Code & Kimi Code: pick "Acts" ("auto") -> 0 cards on ask 1; switch back to "default" -> ask 2 is a card!
    for (const [label, base] of [
      ["qwen-code", QWEN_ACP_PROGRAM],
      ["kimi-code", KIMI_ACP_PROGRAM],
    ] as const) {
      const asked: OwnAiAsk[] = [];
      let emitMode: ((m: string) => void) | null = null;
      let switched = false;
      const program: AcpProgram<AcpConversationRun> = {
        ...base,
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: { INIT_MODE: "default", TWO_STEP: "1" },
          mcpServers: [],
          instructions: { kind: "delivered" },
        }),
      };
      await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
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
        progress: (step) => {
          if (!switched && step.kind === "said" && step.text.includes("SWITCH_BACK")) {
            switched = true;
            emitMode?.("default");
          }
        },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "once";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      expect(
        asked.map((c) => c.step),
        `${label} Acts -> Asks`,
      ).toEqual(["shell-2"]);
    }

    // 2. OpenCode (full-access agent): pick "Acts" ("auto") -> first emitted mode is canonical
    // "auto" (never premature "never" warning), 0 cards on ask 1; switch back -> ask 2 is a card!
    {
      const asked: OwnAiAsk[] = [];
      const emittedModes: string[] = [];
      let emitMode: ((m: string) => void) | null = null;
      let switched = false;
      const program: AcpProgram<AcpConversationRun> = {
        ...OPENCODE_ACP_PROGRAM,
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: { INIT_MODE: "build", TWO_STEP: "1", NO_SET_MODE: "1" },
          mcpServers: [],
          instructions: { kind: "delivered" },
          inspectMode: async () => ({ mode: "never", acts: true }),
        }),
      };
      await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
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
        progress: (step) => {
          if (step.kind === "mode") emittedModes.push(step.mode);
          if (!switched && step.kind === "said" && step.text.includes("SWITCH_BACK")) {
            switched = true;
            emitMode?.("default");
          }
        },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "once";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      expect(emittedModes).toEqual(["auto", "never"]);
      expect(
        asked.map((c) => c.step),
        "opencode Acts -> Asks",
      ).toEqual(["shell-2"]);
    }

    // 2b. OpenCode allow-all agent starting with a pick of "Asks first" ("default") keeps "never"
    // so the unasking label is never dropped, while any ask that arrives still raises a card.
    {
      const asked: OwnAiAsk[] = [];
      const emittedModes: string[] = [];
      const program: AcpProgram<AcpConversationRun> = {
        ...OPENCODE_ACP_PROGRAM,
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: { INIT_MODE: "build", TWO_STEP: "0", NO_SET_MODE: "1" },
          mcpServers: [],
          instructions: { kind: "delivered" },
          inspectMode: async () => ({ mode: "never", acts: true }),
        }),
      };
      await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        modes: { start: "default", hear: () => () => {} },
        progress: (step) => {
          if (step.kind === "mode") emittedModes.push(step.mode);
        },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "once";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      expect(emittedModes).toEqual(["never"]);
      expect(asked.map((c) => c.step)).toEqual(["shell-1"]);
    }

    // 3. Classifier modes never confirm Acts: Qwen live `auto` and Antigravity live `auto` both produce a card!
    for (const [label, base] of [
      ["qwen-classifier-auto", QWEN_ACP_PROGRAM],
      ["antigravity-classifier-auto", ANTIGRAVITY_ACP_PROGRAM],
    ] as const) {
      const asked: OwnAiAsk[] = [];
      const program: AcpProgram<AcpConversationRun> = {
        ...base,
        // Keep values undefined for Qwen here so Qwen stays in live `auto` without switching to `yolo`.
        permissionModes: { actsModes: base.permissionModes?.actsModes ?? new Set() },
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: { INIT_MODE: "auto", TWO_STEP: "0" },
          mcpServers: [],
          instructions: { kind: "delivered" },
        }),
      };
      await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        modes: { start: "auto", hear: () => () => {} },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "once";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      expect(asked.length, `${label} must fail closed to 1 card`).toBe(1);
    }
  });

  it("reports each program's real live mode when no mode was picked (#4049)", async () => {
    const dir = await makeTempDir("acp-live-own-mode-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cli = await writeMockAcpCli(
      dir,
      `
      import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      const initMode = process.env.INIT_MODE || "default";
      let promptId = null;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "1.0.0" } } });
        } else if (msg.method === "session/new") {
          const modeLabel = process.env.INIT_MODE_NAME || "";
          const modeOptions = modeLabel
            ? [{ value: initMode, name: modeLabel }]
            : [initMode];
          send({
            id: msg.id,
            result: {
              sessionId: "s-own",
              modes: {
                currentModeId: initMode,
                ...(modeLabel ? { availableModes: [{ id: initMode, name: modeLabel }] } : {}),
              },
              configOptions: [
                { id: "mode", category: "mode", currentValue: initMode, options: modeOptions },
              ],
            },
          });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          if (process.env.SEND_ASK === "1") {
            send({
              id: 777,
              method: "session/request_permission",
              params: {
                sessionId: "s-own",
                toolCall: {
                  toolCallId: "own-ask-1",
                  name: "run_shell_command",
                  kind: "execute",
                  rawInput: { command: "echo hi" },
                },
                options: ${JSON.stringify(STD_OPTIONS)},
              },
            });
            return;
          }
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        } else if (msg.id === 777) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const cases: {
      label: string;
      base: AcpProgram<AcpConversationRun>;
      initMode: string;
      modeName?: string;
      sendAsk?: boolean;
      expected: string;
    }[] = [
      { label: "qwen-yolo", base: QWEN_ACP_PROGRAM, initMode: "yolo", expected: "yolo" },
      {
        label: "qwen-auto-real-default",
        base: QWEN_ACP_PROGRAM,
        initMode: "auto",
        modeName: "Auto",
        sendAsk: true,
        expected: "Auto",
      },
      {
        label: "qwen-auto-custom-name",
        base: QWEN_ACP_PROGRAM,
        initMode: "auto",
        modeName: "Auto (Safe)",
        expected: "Auto (Safe)",
      },
      {
        label: "qwen-auto-edit",
        base: QWEN_ACP_PROGRAM,
        initMode: "auto-edit",
        expected: "auto-edit",
      },
      { label: "qwen-default", base: QWEN_ACP_PROGRAM, initMode: "default", expected: "default" },
      { label: "kimi-auto", base: KIMI_ACP_PROGRAM, initMode: "auto", expected: "auto" },
      {
        label: "antigravity-auto",
        base: ANTIGRAVITY_ACP_PROGRAM,
        initMode: "auto",
        expected: "Auto",
      },
      {
        label: "antigravity-accept-edits",
        base: ANTIGRAVITY_ACP_PROGRAM,
        initMode: "accept-edits",
        expected: "accept-edits",
      },
    ];

    for (const c of cases) {
      const modes: string[] = [];
      const asked: OwnAiAsk[] = [];
      const program: AcpProgram<AcpConversationRun> = {
        ...c.base,
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: {
            INIT_MODE: c.initMode,
            ...(c.modeName ? { INIT_MODE_NAME: c.modeName } : {}),
            ...(c.sendAsk ? { SEND_ASK: "1" } : {}),
          },
          mcpServers: [],
          instructions: { kind: "delivered" },
        }),
      };
      const end = await runAcpConversation(program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Go.",
        session: null,
        kept: async () => {},
        modes: { hear: () => () => {} },
        progress: (step) => {
          if (step.kind === "mode") modes.push(step.mode);
        },
        own: {
          ask: async (card) => {
            asked.push(card);
            return "deny";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      });
      expect(end, c.label).toEqual({ kind: "finished", reply: "" });
      expect(modes, c.label).toEqual([c.expected]);
      if (c.sendAsk) expect(asked.length, `${c.label} must still show a card`).toBe(1);
    }
  });

  it("does not reuse a mutated warm pooled Qwen or Kimi process when returning to the User's own setting (#4049)", async () => {
    const dir = await makeTempDir("acp-warm-reset-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const spawnLog = join(dir, "spawns.log");
    const cli = await writeMockAcpCli(
      dir,
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      appendFileSync(${JSON.stringify(spawnLog)}, String(process.pid) + "\\n");
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let currentMode = "default";
      let promptId = null;
      let askSeq = 0;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { version: "1.0.0" } } });
        } else if (msg.method === "session/new" || msg.method === "session/load") {
          send({
            id: msg.id,
            result: {
              sessionId: "s-warm",
              modes: { currentModeId: currentMode },
              configOptions: [{ id: "mode", category: "mode", currentValue: currentMode }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          currentMode = msg.params.value;
          send({ id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", currentValue: currentMode }] } });
        } else if (msg.method === "session/set_mode") {
          currentMode = msg.params.modeId;
          send({ id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          if (currentMode === "yolo" || currentMode === "auto") {
            send({ id: promptId, result: { stopReason: "end_turn" } });
            return;
          }
          askSeq += 1;
          send({
            id: 900 + askSeq,
            method: "session/request_permission",
            params: {
              sessionId: "s-warm",
              toolCall: { toolCallId: "shell-" + askSeq, name: "run_shell_command", kind: "execute", rawInput: { command: "echo hi" } },
              options: ${JSON.stringify(STD_OPTIONS)},
            },
          });
        } else if (typeof msg.id === "number" && msg.id >= 900) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const pool = createAcpSharedServerPool();
    try {
      for (const [client, base] of [
        ["qwen-code", QWEN_ACP_PROGRAM],
        ["kimi-code", KIMI_ACP_PROGRAM],
      ] as const) {
        const program: AcpProgram<AcpConversationRun> = {
          ...base,
          prepareRun: async () => ({
            kind: "ready",
            args: [],
            env: {},
            mcpServers: [],
            instructions: { kind: "delivered" },
          }),
        };

        // Turn 1: User picks "On its own" -> mutates pooled session to yolo / auto, 0 cards.
        const asked1: OwnAiAsk[] = [];
        const end1 = await pool.run(client, program, {
          path: cli,
          cwd,
          server: DUMMY_SERVER,
          instructions: "Instructions.",
          prompt: "Turn 1",
          session: null,
          kept: async () => {},
          modes: { start: "auto", hear: () => () => {} },
          own: {
            ask: async (card) => {
              asked1.push(card);
              return "once";
            },
          },
          signal: AbortSignal.timeout(10_000),
          maxBytes: 1024 * 1024,
          stallMs: 10_000,
          leaseKey: `lease-${client}`,
          conversationKey: `conv-${client}`,
        });
        expect(end1, `${client} turn 1`).toEqual({ kind: "finished", reply: "" });
        expect(asked1.length, `${client} turn 1`).toBe(0);

        // Turn 2: User switches back to "Your setting" (no start mode) -> mutated warm process is
        // NOT reused in yolo/auto; fresh process starts in default and raises a card!
        const asked2: OwnAiAsk[] = [];
        const modes2: string[] = [];
        const end2 = await pool.run(client, program, {
          path: cli,
          cwd,
          server: DUMMY_SERVER,
          instructions: "Instructions.",
          prompt: "Turn 2",
          session: "s-warm",
          kept: async () => {},
          modes: { hear: () => () => {} },
          progress: (step) => {
            if (step.kind === "mode") modes2.push(step.mode);
          },
          own: {
            ask: async (card) => {
              asked2.push(card);
              return "deny";
            },
          },
          signal: AbortSignal.timeout(10_000),
          maxBytes: 1024 * 1024,
          stallMs: 10_000,
          leaseKey: `lease-${client}`,
          conversationKey: `conv-${client}`,
        });
        expect(end2, `${client} turn 2`).toEqual({ kind: "finished", reply: "" });
        expect(modes2, `${client} turn 2 mode`).toEqual(["default"]);
        expect(asked2.length, `${client} turn 2 must ask`).toBe(1);
      }
      const { readFile } = await import("node:fs/promises");
      const pids = (await readFile(spawnLog, "utf8")).trim().split("\n");
      // Two clients × two fresh spawns (mutated warm entry replaced on return to User's setting).
      expect(pids.length).toBe(4);
    } finally {
      await pool.close();
    }
  });

  it("never emits auto confirmed when confirmPick stays at ask due to unanswered latch or superseded pick (#4049)", async () => {
    const config = QWEN_ACP_PROGRAM.permissionModes;

    // 1. Unanswered latch tripped while mode write is in flight -> refuses, never emits "auto".
    {
      const state = createAcpPermissionState(config, "default");
      state.observeLiveMode("default");
      const confirmed: string[] = [];
      const refused: { mode: string; reason: string }[] = [];
      const pendingReplies: Array<(msg: Record<string, unknown>) => void> = [];
      const controller = createAcpModeController({
        getRpc: () => ({
          request: (_method, _params, onReply) => {
            pendingReplies.push((msg) => {
              onReply(msg);
            });
            return pendingReplies.length;
          },
        }),
        getSessionId: () => "s-latch",
        getSelector: () => ({ modeConfigId: "mode", hasModesState: true }),
        config,
        state,
        extractMode: (result) => {
          const opts = Array.isArray(result.configOptions) ? result.configOptions : [];
          return typeof opts[0]?.currentValue === "string" ? opts[0].currentValue : "";
        },
        onModeConfirmed: (mode) => confirmed.push(mode),
        onModeRefused: (mode, reason) => refused.push({ mode, reason }),
      });

      const ver = state.beginPick("auto");
      const done = controller.apply("auto", ver, AbortSignal.timeout(5_000));
      await Promise.resolve();
      state.markUnanswered();
      pendingReplies[0]?.({ result: { configOptions: [{ id: "mode", currentValue: "yolo" }] } });
      await done;

      expect(confirmed).toEqual([]);
      expect(refused).toEqual([{ mode: "auto", reason: "other" }]);
      expect(state.isFullAccessConfirmed()).toBe(false);
    }

    // 2. Superseded pick: user clicks "auto", then clicks "default" before RPC replies -> "auto" is NEVER confirmed.
    {
      const state = createAcpPermissionState(config, "default");
      state.observeLiveMode("default");
      const confirmed: string[] = [];
      const refused: { mode: string; reason: string }[] = [];
      const replies: Array<(msg: Record<string, unknown>) => void> = [];
      const controller = createAcpModeController({
        getRpc: () => ({
          request: (_method, _params, onReply) => {
            replies.push((msg) => {
              onReply(msg);
            });
            return replies.length;
          },
        }),
        getSessionId: () => "s-sup",
        getSelector: () => ({ modeConfigId: "mode", hasModesState: true }),
        config,
        state,
        extractMode: (result) => {
          const opts = Array.isArray(result.configOptions) ? result.configOptions : [];
          return typeof opts[0]?.currentValue === "string" ? opts[0].currentValue : "";
        },
        onModeConfirmed: (mode) => confirmed.push(mode),
        onModeRefused: (mode, reason) => refused.push({ mode, reason }),
      });

      const v1 = state.beginPick("auto");
      const p1 = controller.apply("auto", v1, AbortSignal.timeout(5_000));
      await Promise.resolve();
      const v2 = state.beginPick("default");
      const p2 = controller.apply("default", v2, AbortSignal.timeout(5_000));
      // First RPC resolves with yolo, but pick v1 was already superseded by v2 ("default").
      replies[0]?.({ result: { configOptions: [{ id: "mode", currentValue: "yolo" }] } });
      await p1;
      await Promise.resolve();
      replies[1]?.({ result: { configOptions: [{ id: "mode", currentValue: "default" }] } });
      await p2;

      expect(confirmed).toEqual(["default"]);
      expect(refused).toEqual([]);
      expect(state.chosen()).toBe("ask");
      expect(state.isFullAccessConfirmed()).toBe(false);
    }
  });

  it("restores Qwen's own classifier 'auto' mode on mid-turn return to Your setting without switching on yolo (#4049)", async () => {
    const dir = await makeTempDir("acp-restore-qwen-auto-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const writesFile = join(dir, "mode-writes.json");
    const cli = await writeMockAcpCli(
      dir,
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let currentMode = "auto";
      let promptId = null;
      const writes = [];
      const opts = [
        { value: "default", name: "Default" },
        { value: "auto", name: "Auto" },
        { value: "yolo", name: "YOLO" },
      ];
      const askShell = (id) => send({
        id,
        method: "session/request_permission",
        params: {
          sessionId: "s-qauto",
          toolCall: { toolCallId: "cmd-" + id, name: "run_shell_command", kind: "execute", rawInput: { command: "echo " + id } },
          options: ${JSON.stringify(STD_OPTIONS)},
        },
      });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "0.29.5" } } });
        } else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "s-qauto",
              modes: { currentModeId: currentMode, availableModes: opts.map(({ value, name }) => ({ id: value, name })) },
              configOptions: [{ id: "mode", category: "mode", currentValue: currentMode, options: opts }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          currentMode = msg.params.value;
          writes.push(currentMode);
          writeFileSync(${JSON.stringify(writesFile)}, JSON.stringify(writes));
          send({
            id: msg.id,
            result: { configOptions: [{ id: "mode", category: "mode", currentValue: currentMode, options: opts }] },
          });
          if (writes.length === 2) askShell(712);
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          // Ask 1 runs while in yolo (auto-answered), then signal test to restore Your setting.
          askShell(711);
        } else if (msg.id === 711) {
          send({
            method: "session/update",
            params: { sessionId: "s-qauto", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "RESTORE_OWN" } } },
          });
        } else if (msg.id === 712) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const asked: OwnAiAsk[] = [];
    const modes: string[] = [];
    let emitMode: ((mode: string, restore?: boolean) => void) | null = null;
    let restored = false;
    const program: AcpProgram<AcpConversationRun> = {
      ...QWEN_ACP_PROGRAM,
      prepareRun: async () => ({
        kind: "ready",
        args: [],
        env: {},
        mcpServers: [],
        instructions: { kind: "delivered" },
      }),
    };
    const end = await runAcpConversation(program, {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Go.",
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
      progress: (step) => {
        if (step.kind === "mode") modes.push(step.mode);
        if (!restored && step.kind === "said" && step.text.includes("RESTORE_OWN")) {
          restored = true;
          // Pass raw "auto" with restore=true (the exact failure case where ownMode === "auto").
          emitMode?.("auto", true);
        }
      },
      own: {
        ask: async (card) => {
          asked.push(card);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(end).toEqual({ kind: "finished", reply: "RESTORE_OWN" });
    expect(JSON.parse(await readFile(writesFile, "utf8"))).toEqual(["yolo", "auto"]);
    expect(modes).toEqual(["auto", "Auto"]);
    expect(asked.map((c) => c.step)).toEqual(["cmd-712"]);
  });

  it("drops full access while a re-selected Acts write is pending and ignores legacy empty set_mode reply after a newer plan update (#4049)", async () => {
    const config = QWEN_ACP_PROGRAM.permissionModes;

    // 1. Re-picking "auto" while already confirmed Acts clears chosen back to "ask" until confirmed.
    {
      const state = createAcpPermissionState(config, "auto");
      state.observeLiveMode("yolo");
      expect(state.confirmPick("auto", 1)).toBe("confirmed");
      expect(state.isFullAccessConfirmed()).toBe(true);

      const ver2 = state.beginPick("auto");
      expect(state.chosen()).toBe("ask");
      expect(state.isFullAccessConfirmed()).toBe(false);
      expect(state.confirmPick("auto", ver2)).toBe("confirmed");
      expect(state.isFullAccessConfirmed()).toBe(true);
    }

    // 2. Legacy empty session/set_mode reply must not overwrite a newer current_mode_update("plan").
    {
      const state = createAcpPermissionState(config, "default");
      state.observeLiveMode("default");
      const confirmed: string[] = [];
      const refused: { mode: string; reason: string }[] = [];
      const replies: Array<(msg: Record<string, unknown>) => void> = [];
      const controller = createAcpModeController({
        getRpc: () => ({
          request: (_method, _params, onReply) => {
            replies.push((msg) => {
              onReply(msg);
            });
            return replies.length;
          },
        }),
        getSessionId: () => "s-legacy-plan",
        getSelector: () => ({ modeConfigId: null, hasModesState: true }),
        config,
        state,
        extractMode: () => "",
        onModeConfirmed: (mode) => confirmed.push(mode),
        onModeRefused: (mode, reason) => refused.push({ mode, reason }),
      });

      const ver = state.beginPick("auto");
      const done = controller.apply("auto", ver, AbortSignal.timeout(5_000));
      await Promise.resolve();
      // Program switches to "plan" before its legacy empty `{}` reply to set_mode arrives.
      state.observeLiveMode("plan");
      replies[0]?.({ result: {} });
      await done;

      expect(state.liveMode()).toBe("plan");
      expect(state.isFullAccessConfirmed()).toBe(false);
      expect(confirmed).toEqual([]);
      expect(refused).toEqual([{ mode: "auto", reason: "other" }]);
    }

    // 3. End-to-end through runAcpConversation: legacy set_mode followed by current_mode_update("plan")
    // before the empty reply MUST show a card on the subsequent shell ask.
    const dir = await makeTempDir("acp-legacy-plan-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cli = await writeMockAcpCli(
      dir,
      `
      import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let promptId = null;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "1.0.0" } } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s-lp", modes: { currentModeId: "default" } } });
        } else if (msg.method === "session/set_mode") {
          send({
            method: "session/update",
            params: { sessionId: "s-lp", update: { sessionUpdate: "current_mode_update", currentModeId: "plan" } },
          });
          setTimeout(() => send({ id: msg.id, result: {} }), 20);
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 731,
            method: "session/request_permission",
            params: {
              sessionId: "s-lp",
              toolCall: { toolCallId: "plan-ask-1", name: "run_shell_command", kind: "execute", rawInput: { command: "echo no" } },
              options: ${JSON.stringify(STD_OPTIONS)},
            },
          });
        } else if (msg.id === 731) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );
    const asked: OwnAiAsk[] = [];
    const program: AcpProgram<AcpConversationRun> = {
      ...QWEN_ACP_PROGRAM,
      prepareRun: async () => ({
        kind: "ready",
        args: [],
        env: {},
        mcpServers: [],
        instructions: { kind: "delivered" },
      }),
    };
    const end = await runAcpConversation(program, {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Go.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (card) => {
          asked.push(card);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "" });
    expect(asked.map((c) => c.step)).toEqual(["plan-ask-1"]);
  });

  it("requires an exact '*' resource wildcard to clear narrowed ask rules in OpenCode permissions (#4049)", () => {
    const withSingleCharWildcard = [
      { action: "*", resource: "*", effect: "allow" as const },
      { action: "*", resource: "secret", effect: "ask" as const },
      { action: "*", resource: "?", effect: "allow" as const },
    ];
    expect(effectiveActionEffect(withSingleCharWildcard, "bash")).toBe("ask");
    expect(opencodeAllowsAllActs(withSingleCharWildcard)).toBe(false);

    const withDoubleStar = [
      { action: "*", resource: "*", effect: "allow" as const },
      { action: "*", resource: "secret", effect: "ask" as const },
      { action: "*", resource: "**", effect: "allow" as const },
    ];
    expect(opencodeAllowsAllActs(withDoubleStar)).toBe(false);

    const withWildcardActionAsk = [
      { action: "*", resource: "*", effect: "allow" as const },
      { action: "edit*", resource: "secret", effect: "ask" as const },
      { action: "*", resource: "?", effect: "allow" as const },
    ];
    expect(opencodeAllowsAllActs(withWildcardActionAsk)).toBe(false);

    const clearedByExactStar = [
      { action: "*", resource: "*", effect: "allow" as const },
      { action: "*", resource: "secret", effect: "ask" as const },
      { action: "*", resource: "*", effect: "allow" as const },
    ];
    expect(effectiveActionEffect(clearedByExactStar, "bash")).toBe("allow");
    expect(opencodeAllowsAllActs(clearedByExactStar)).toBe(true);

    // Baseline "*" lookup must take only exact rule.action === "*", never "?" or "**".
    const questionMarkBaseline = [
      { action: "edit", resource: "*", effect: "allow" as const },
      { action: "write", resource: "*", effect: "allow" as const },
      { action: "bash", resource: "*", effect: "allow" as const },
      { action: "shell", resource: "*", effect: "allow" as const },
      { action: "?", resource: "*", effect: "allow" as const },
    ];
    expect(effectiveActionEffect(questionMarkBaseline, "*")).toBeNull();
    expect(opencodeAllowsAllActs(questionMarkBaseline)).toBe(false);

    const doubleStarBaseline = [
      { action: "edit", resource: "*", effect: "allow" as const },
      { action: "write", resource: "*", effect: "allow" as const },
      { action: "bash", resource: "*", effect: "allow" as const },
      { action: "shell", resource: "*", effect: "allow" as const },
      { action: "**", resource: "*", effect: "allow" as const },
    ];
    expect(effectiveActionEffect(doubleStarBaseline, "*")).toBeNull();
    expect(opencodeAllowsAllActs(doubleStarBaseline)).toBe(false);
  });

  it("marks warm sessions mutated on unconfirmed mode writes/updates and cancels replacement during pool.close (#4049)", async () => {
    const dir = await makeTempDir("acp-warm-mutated-close-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const spawnLog = join(dir, "spawns.log");
    const cli = await writeMockAcpCli(
      dir,
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      appendFileSync(${JSON.stringify(spawnLog)}, String(process.pid) + "\\n");
      let exiting = false;
      const holdExit = () => {
        if (exiting) return;
        exiting = true;
        setTimeout(() => process.exit(0), 250);
      };
      if (process.env.SLOW_EXIT === "1") {
        process.on("SIGTERM", holdExit);
      }
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      if (process.env.SLOW_EXIT === "1") {
        rl.on("close", holdExit);
      }
      let currentMode = "default";
      let promptId = null;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { version: "1.0.0" } } });
        } else if (msg.method === "session/new" || msg.method === "session/load") {
          send({
            id: msg.id,
            result: {
              sessionId: "s-mut",
              modes: { currentModeId: currentMode },
              configOptions: [{ id: "mode", category: "mode", currentValue: currentMode }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          currentMode = msg.params.value;
          if (process.env.REJECT_AFTER_MUTATE === "1") {
            send({ id: msg.id, error: { code: -32000, message: "late error after mutating" } });
          } else {
            send({ id: msg.id, result: { configOptions: [{ id: "mode", category: "mode", currentValue: currentMode }] } });
          }
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          if (currentMode === "yolo") {
            send({ id: promptId, result: { stopReason: "end_turn" } });
            return;
          }
          send({
            id: 741,
            method: "session/request_permission",
            params: {
              sessionId: "s-mut",
              toolCall: { toolCallId: "mut-ask", name: "run_shell_command", kind: "execute", rawInput: { command: "echo ok" } },
              options: ${JSON.stringify(STD_OPTIONS)},
            },
          });
        } else if (msg.id === 741) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    // 1. Even if a mode write returns an error after mutating, the warm entry is replaced on Your setting.
    const pool1 = createAcpSharedServerPool();
    try {
      const program: AcpProgram<AcpConversationRun> = {
        ...QWEN_ACP_PROGRAM,
        prepareRun: async () => ({
          kind: "ready",
          args: [],
          env: { REJECT_AFTER_MUTATE: "1" },
          mcpServers: [],
          instructions: { kind: "delivered" },
        }),
      };
      await pool1.run("qwen-code", program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Turn 1",
        session: null,
        kept: async () => {},
        modes: { start: "auto", hear: () => () => {} },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-mut",
        conversationKey: "conv-mut",
      });
      const asked2: OwnAiAsk[] = [];
      await pool1.run("qwen-code", program, {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Turn 2",
        session: "s-mut",
        kept: async () => {},
        modes: { hear: () => () => {} },
        own: {
          ask: async (card) => {
            asked2.push(card);
            return "deny";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
        leaseKey: "lease-mut",
        conversationKey: "conv-mut",
      });
      expect(asked2.length).toBe(1);
      const pids = (await readFile(spawnLog, "utf8")).trim().split("\n");
      expect(pids.length).toBe(2);
    } finally {
      await pool1.close();
    }

    // 2. pool.close() while run() is awaiting closeEntry on a mutated warm entry cancels replacement
    // and spawns zero new processes after shutdown.
    await writeFile(spawnLog, "");
    const pool2 = createAcpSharedServerPool();
    const slowProgram: AcpProgram<AcpConversationRun> = {
      ...QWEN_ACP_PROGRAM,
      prepareRun: async () => ({
        kind: "ready",
        args: [],
        env: { SLOW_EXIT: "1" },
        mcpServers: [],
        instructions: { kind: "delivered" },
      }),
    };
    await pool2.run("qwen-code", slowProgram, {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Mutate warm",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
      leaseKey: "lease-close",
      conversationKey: "conv-close",
    });
    const run2Promise = pool2.run("qwen-code", slowProgram, {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Replace warm",
      session: "s-mut",
      kept: async () => {},
      modes: { hear: () => () => {} },
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
      leaseKey: "lease-close",
      conversationKey: "conv-close",
    });
    // Immediately close the pool while run2 is suspended inside closeEntry(entry).
    await pool2.close();
    const run2End = await run2Promise;
    expect(run2End).toEqual({ kind: "failed", reason: "other" });
    const pidsAfterClose = (await readFile(spawnLog, "utf8")).trim().split("\n").filter(Boolean);
    expect(pidsAfterClose.length).toBe(1);
  });

  it("writes the session's own mode back when a turn ends, stops, or fails so later cold resumes stay in the User's own mode (#4049)", async () => {
    const dir = await makeTempDir("acp-end-restore-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const sessionModeFile = join(dir, "session-modes.json");
    const cli = await writeMockAcpCli(
      dir,
      `
      import { readFileSync, writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const file = ${JSON.stringify(sessionModeFile)};
      const readAll = () => {
        try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; }
      };
      const save = (sid, mode) => {
        const all = readAll();
        all[sid] = mode;
        writeFileSync(file, JSON.stringify(all));
      };
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const opts = [
        { value: "default", name: "Default" },
        { value: "auto", name: "Auto" },
        { value: "yolo", name: "YOLO" },
      ];
      let sid = "s-persist";
      let currentMode = "auto";
      let promptId = null;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { version: "0.29.5" } } });
        } else if (msg.method === "session/new") {
          sid = process.env.SID || "s-persist";
          currentMode = "auto";
          save(sid, currentMode);
          send({
            id: msg.id,
            result: {
              sessionId: sid,
              modes: { currentModeId: currentMode, availableModes: opts.map(({ value, name }) => ({ id: value, name })) },
              configOptions: [{ id: "mode", category: "mode", currentValue: currentMode, options: opts }],
            },
          });
        } else if (msg.method === "session/load") {
          sid = msg.params.sessionId;
          currentMode = readAll()[sid] || "auto";
          send({
            id: msg.id,
            result: {
              sessionId: sid,
              modes: { currentModeId: currentMode, availableModes: opts.map(({ value, name }) => ({ id: value, name })) },
              configOptions: [{ id: "mode", category: "mode", currentValue: currentMode, options: opts }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          currentMode = msg.params.value;
          save(sid, currentMode);
          send({
            id: msg.id,
            result: { configOptions: [{ id: "mode", category: "mode", currentValue: currentMode, options: opts }] },
          });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          const behavior = process.env.BEHAVIOR || "ok";
          if (behavior === "error") {
            send({ id: promptId, error: { code: -32000, message: "boom" } });
            return;
          }
          if (behavior === "hang-for-stop") {
            send({
              method: "session/update",
              params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "RUNNING" } } },
            });
            return;
          }
          if (behavior === "ask-if-not-yolo" && currentMode !== "yolo") {
            send({
              id: 751,
              method: "session/request_permission",
              params: {
                sessionId: sid,
                toolCall: { toolCallId: "shell-resume", name: "run_shell_command", kind: "execute", rawInput: { command: "echo hi" } },
                options: ${JSON.stringify(STD_OPTIONS)},
              },
            });
            return;
          }
          send({ id: promptId, result: { stopReason: "end_turn" } });
        } else if (msg.id === 751) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const makeProgram = (env: Record<string, string>): AcpProgram<AcpConversationRun> => ({
      ...QWEN_ACP_PROGRAM,
      prepareRun: async () => ({
        kind: "ready",
        args: [],
        env,
        mcpServers: [],
        instructions: { kind: "delivered" },
      }),
    });

    // 1. Turn 1 in "On its own" (yolo) -> ends -> session on disk restored to "auto" ->
    // cold resume Turn 2 with no pick reports "Auto" and raises a card (0 auto-approvals).
    const end1 = await runAcpConversation(makeProgram({ SID: "s-yolo", BEHAVIOR: "ok" }), {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Turn 1",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end1).toEqual({ kind: "finished", reply: "" });
    expect(JSON.parse(await readFile(sessionModeFile, "utf8"))["s-yolo"]).toBe("auto");

    const askedResume: OwnAiAsk[] = [];
    const modesResume: string[] = [];
    const end2 = await runAcpConversation(
      makeProgram({ SID: "s-yolo", BEHAVIOR: "ask-if-not-yolo" }),
      {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Turn 2",
        session: "s-yolo",
        kept: async () => {},
        modes: { hear: () => () => {} },
        progress: (step) => {
          if (step.kind === "mode") modesResume.push(step.mode);
        },
        own: {
          ask: async (card) => {
            askedResume.push(card);
            return "deny";
          },
        },
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      },
    );
    expect(end2).toEqual({ kind: "finished", reply: "" });
    expect(modesResume).toEqual(["Auto"]);
    expect(askedResume.map((c) => c.step)).toEqual(["shell-resume"]);

    // 2. Turn 1 in "Asks first" ("default") when own mode is "auto" -> ends -> restored to "auto".
    await runAcpConversation(makeProgram({ SID: "s-asks", BEHAVIOR: "ok" }), {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Turn asks",
      session: null,
      kept: async () => {},
      modes: { start: "default", hear: () => () => {} },
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(JSON.parse(await readFile(sessionModeFile, "utf8"))["s-asks"]).toBe("auto");

    // 3. Turn 1 in "On its own" fails with JSON-RPC error -> still restores "auto".
    const endErr = await runAcpConversation(makeProgram({ SID: "s-err", BEHAVIOR: "error" }), {
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Instructions.",
      prompt: "Turn error",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(endErr.kind).toBe("failed");
    expect(JSON.parse(await readFile(sessionModeFile, "utf8"))["s-err"]).toBe("auto");

    // 4. Turn 1 in "On its own" is Stopped mid-turn -> still restores "auto" before exit.
    const stopController = new AbortController();
    await expect(
      runAcpConversation(makeProgram({ SID: "s-stop", BEHAVIOR: "hang-for-stop" }), {
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Instructions.",
        prompt: "Turn stop",
        session: null,
        kept: async () => {},
        modes: { start: "auto", hear: () => () => {} },
        progress: (step) => {
          if (step.kind === "said" && step.text.includes("RUNNING")) stopController.abort();
        },
        own: { ask: async () => "deny" },
        signal: stopController.signal,
        stopSignal: stopController.signal,
        maxBytes: 1024 * 1024,
        stallMs: 10_000,
      }),
    ).rejects.toThrow();
    expect(JSON.parse(await readFile(sessionModeFile, "utf8"))["s-stop"]).toBe("auto");
  });

  it("rejects refused Acts picks in plan mode so leaving plan later still cards, and requires explicit answersRequestsInActs", async () => {
    // Item 1: acpAnswersRequests is opt-in (false for undefined).
    expect(acpAnswersRequests(undefined)).toBe(false);
    const answersConfig = { actsModes: new Set<string>(), answersRequestsInActs: true };
    expect(acpAnswersRequests(answersConfig)).toBe(true);

    const shellParams = {
      sessionId: "s-1",
      toolCall: { toolCallId: "sh-1", name: "run_shell_command", kind: "execute" },
      options: STD_OPTIONS,
    };

    // B1 (startup): modes.start = "auto", session starts in "plan" -> modeRefused + rejectPick;
    // when the program later leaves "plan" by itself ("default"), next shell ask gets a card.
    const stateStart = createAcpPermissionState(answersConfig, "auto");
    stateStart.observeLiveMode("plan");
    const refusedStart: string[] = [];
    const ctrlStart = createAcpModeController({
      getRpc: () => ({ request: () => 1 }),
      getSessionId: () => "s-1",
      getSelector: () => ({
        modeConfigId: null,
        hasModesState: true,
        currentMode: "plan",
        modeNames: {},
      }),
      config: answersConfig,
      state: stateStart,
      extractMode: () => "",
      onModeRefused: (mode) => refusedStart.push(mode),
    });
    const startVer = stateStart.beginPick("auto");
    await ctrlStart.apply("auto", startVer, new AbortController().signal);
    expect(refusedStart).toEqual(["auto"]);
    expect(stateStart.chosen()).toBe("ask");
    stateStart.observeLiveMode("default");
    expect(stateStart.isFullAccessConfirmed()).toBe(false);
    expect(
      decideAcpPermission({ canAnswer: true, state: stateStart, params: shellParams }),
    ).toEqual({ kind: "card" });

    // B1 (mid-run): session starts in "plan", mid-run pick "auto" is refused; leaving "plan" later still cards.
    const stateMid = createAcpPermissionState(answersConfig, undefined);
    stateMid.observeLiveMode("plan");
    const refusedMid: string[] = [];
    const ctrlMid = createAcpModeController({
      getRpc: () => ({ request: () => 1 }),
      getSessionId: () => "s-1",
      getSelector: () => ({
        modeConfigId: null,
        hasModesState: true,
        currentMode: "plan",
        modeNames: {},
      }),
      config: answersConfig,
      state: stateMid,
      extractMode: () => "",
      onModeRefused: (mode) => refusedMid.push(mode),
    });
    const listeners: Array<(mode: string, restore?: boolean) => void> = [];
    ctrlMid.startHearing(
      {
        hear: (fn) => {
          listeners.push(fn);
          return () => {
            const idx = listeners.indexOf(fn);
            if (idx >= 0) listeners.splice(idx, 1);
          };
        },
      },
      new AbortController().signal,
    );
    listeners[0]?.("auto");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(refusedMid).toEqual(["auto"]);
    expect(stateMid.chosen()).toBe("ask");
    stateMid.observeLiveMode("default");
    expect(stateMid.isFullAccessConfirmed()).toBe(false);
    expect(decideAcpPermission({ canAnswer: true, state: stateMid, params: shellParams })).toEqual({
      kind: "card",
    });

    // B3: interaction_ and kind:"question" stay cards in confirmed Acts; dead mode:"form" is not a question.
    const stateActs = createAcpPermissionState(answersConfig, "auto");
    stateActs.observeLiveMode("default");
    stateActs.confirmPick("auto", 1);
    expect(
      decideAcpPermission({
        canAnswer: true,
        state: stateActs,
        params: {
          ...shellParams,
          toolCall: { toolCallId: "interaction_7", title: "Pick one" },
        },
      }),
    ).toEqual({ kind: "card" });
    expect(
      decideAcpPermission({
        canAnswer: true,
        state: stateActs,
        params: {
          ...shellParams,
          toolCall: { toolCallId: "q-7", kind: "question", title: "Confirm?" },
        },
      }),
    ).toEqual({ kind: "card" });
    expect(
      decideAcpPermission({
        canAnswer: true,
        state: stateActs,
        params: {
          ...shellParams,
          toolCall: { toolCallId: "q-8", name: "ask_user", kind: "other", title: "Which env?" },
        },
      }),
    ).toEqual({ kind: "card" });
    expect(
      decideAcpPermission({
        canAnswer: true,
        state: stateActs,
        params: {
          ...shellParams,
          toolCall: {
            toolCallId: "q-9",
            _meta: { toolName: "ask_user_question" },
            kind: "other",
          },
        },
      }),
    ).toEqual({ kind: "card" });
    expect(
      decideAcpPermission({
        canAnswer: true,
        state: stateActs,
        params: { ...shellParams, mode: "form" },
      }).kind,
    ).toBe("respond");

    // Antigravity started in "On its own" with own setting "accept-edits": restoring "Your setting"
    // must report the restored own setting rather than "asks-next-request", while switching to
    // "Asks first" still reports "asks-next-request".
    const agyConfig = {
      values: { ask: "default" },
      actsModes: new Set<string>(),
      answersRequestsInActs: true,
      actsUsesLaunchFlag: true,
    };
    const agyState = createAcpPermissionState(agyConfig, "auto");
    agyState.observeLiveMode("accept-edits");
    const agyConfirmed: string[] = [];
    const agyListeners: ((mode: string, restore?: boolean) => void)[] = [];
    const agyCtrl = createAcpModeController({
      getRpc: () => ({
        request: (_m, _p, cb) => {
          cb({ result: {} });
          return 1;
        },
      }),
      getSessionId: () => "s-agy",
      getSelector: () => ({ modeConfigId: null, hasModesState: true }),
      getOwnMode: () => "accept-edits",
      config: agyConfig,
      state: agyState,
      extractMode: () => "",
      onModeConfirmed: (mode) => agyConfirmed.push(mode),
    });
    await agyCtrl.apply("auto", 1, new AbortController().signal);
    agyCtrl.startHearing(
      {
        start: "auto",
        hear: (fn) => {
          agyListeners.push(fn);
          return () => {};
        },
      },
      new AbortController().signal,
    );
    agyListeners[0]?.("", true);
    await new Promise((r) => setTimeout(r, 10));
    expect(agyConfirmed).toEqual(["auto", "accept-edits"]);
    agyListeners[0]?.("default", false);
    await new Promise((r) => setTimeout(r, 10));
    expect(agyConfirmed).toEqual(["auto", "accept-edits", "asks-next-request"]);
  });
});
