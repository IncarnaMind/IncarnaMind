/**
 * Offered ACP permission answers verbatim in a Note's conversation (#4049, ADR-0026, ADR-0034):
 * - Real recorded option frames from Goose 1.61.1, Qwen Code 0.29.1, OpenCode 2.1.4, Kimi Code
 *   2.3.1, Antigravity 1.5.20 (+ `_meta["agy.security.warning"]`), and Gemini CLI 0.71.1.
 * - Verbatim optionId replies, refusal of any unoffered answer at both ACP and core boundaries.
 * - In "On its own", IncarnaMind answers `allow_once` only (never `allow_always`), and steering
 *   writes/commands always show a card even in confirmed "On its own".
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiAsk } from "../../src/core/adapters";
import type { AgentLaunch } from "../../src/core/api";
import { type AcpProgram, runAcpConversation } from "../../src/main/acpAdapter";
import { GENERAL_ACP_ASKS, questionOfAcp } from "../../src/main/acpAsks";
import {
  answerOfferedOption,
  isSteeringAcpAction,
  offeredOptionsOfAcp,
} from "../../src/main/acpOfferedOptions";
import {
  type AcpPermissionModeConfig,
  createAcpPermissionState,
  decideAcpPermission,
} from "../../src/main/acpPermissionMode";
import { GEMINI_ACP_PROGRAM } from "../../src/main/geminiAcp";
import { GOOSE_ACP_ASKS } from "../../src/main/gooseAcp";
import { KIMI_ACP_ASKS } from "../../src/main/kimiAsks";
import { actionOfOpenCodeTool, questionOfOpenCode } from "../../src/main/opencodeAsks";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import { QWEN_ACP_PROGRAM } from "../../src/main/qwenAcp";
import { NOTE_SESSION_SERVER } from "../../src/shared/agentSocket";
import { type MessageKey, translate } from "../../src/shared/i18n";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const PLACES: Places = {
  folders: ["/data/conversation"],
  home: "/Users/someone",
  codexHome: "/Users/someone/.codex",
  opencodeConfig: "/Users/someone/.config/opencode",
  opencodeData: "/Users/someone/.local/share/opencode",
  kimiHome: "/Users/someone/.kimi-code",
};
const STEERING = agentSteering(PLACES);
const SERVER = NOTE_SESSION_SERVER;
const DUMMY_SERVER: AgentLaunch = { command: process.execPath, args: ["-e", ""], env: {} };

// Real wire option shapes recorded from installed binaries (#4049).
const GOOSE_1_61_1_OPTIONS = [
  { optionId: "allow_always", name: "allow_always", kind: "allow_always" },
  { optionId: "allow_once", name: "allow_once", kind: "allow_once" },
  { optionId: "reject_once", name: "reject_once", kind: "reject_once" },
  { optionId: "reject_always", name: "reject_always", kind: "reject_always" },
];

const QWEN_0_29_1_OPTIONS = [
  { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
  {
    optionId: "proceed_always_project",
    name: "Always Allow in project: run_shell_command(echo hi)",
    kind: "allow_always",
  },
  {
    optionId: "proceed_always_user",
    name: "Always Allow for user: run_shell_command(echo hi)",
    kind: "allow_always",
  },
  { optionId: "cancel", name: "Reject", kind: "reject_once" },
];

const OPENCODE_2_1_4_OPTIONS = [
  { optionId: "once", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

const KIMI_2_3_1_OPTIONS = [
  { optionId: "approve_once", name: "Approve once", kind: "allow_once" },
  { optionId: "approve_always", name: "Approve for this session", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

const GEMINI_0_71_1_OPTIONS = [
  { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
  { optionId: "proceed_always", name: "Allow for this session", kind: "allow_always" },
  {
    optionId: "proceed_always_server",
    name: 'Allow all "incarnamind_note" server tools for this session',
    kind: "allow_always",
  },
  {
    optionId: "proceed_always_tool",
    name: 'Allow tool "read_mind" for this session',
    kind: "allow_always",
  },
  {
    optionId: "proceed_always_and_save",
    name: "Allow this tool for all future sessions",
    kind: "allow_always",
  },
  { optionId: "cancel", name: "Reject", kind: "reject_once" },
];

const ANTIGRAVITY_1_5_20_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];

describe("ACP offered permission answers (#4049)", () => {
  it("preserves exact offered order and labels for Goose, Qwen, OpenCode, Kimi, Gemini, and Antigravity, relabeling kind-named options in EN and zh-CN", () => {
    const enLabel = (o: { label: string; kind: string }) =>
      o.label !== "" ? o.label : translate("en", `ownAsk.option.${o.kind}` as MessageKey);
    const zhLabel = (o: { label: string; kind: string }) =>
      o.label !== "" ? o.label : translate("zh-CN", `ownAsk.option.${o.kind}` as MessageKey);

    // Goose 1.61.1 sends kind names as `name`; label becomes "" and UI shows localized labels.
    const goose = offeredOptionsOfAcp({ options: GOOSE_1_61_1_OPTIONS });
    expect(goose).toEqual([
      { id: "allow_always", label: "", kind: "allow_always" },
      { id: "allow_once", label: "", kind: "allow_once" },
      { id: "reject_once", label: "", kind: "reject_once" },
      { id: "reject_always", label: "", kind: "reject_always" },
    ]);
    expect(goose?.map(enLabel)).toEqual(["Always allow", "Allow", "Deny", "Always deny"]);
    expect(goose?.map(zhLabel)).toEqual(["始终允许", "允许", "拒绝", "始终拒绝"]);

    // Qwen 0.29.1 preserves dynamic project/user labels verbatim in offered order.
    const qwen = offeredOptionsOfAcp({ options: QWEN_0_29_1_OPTIONS });
    expect(qwen?.map((o) => [o.id, o.label, o.kind])).toEqual([
      ["proceed_once", "Allow", "allow_once"],
      [
        "proceed_always_project",
        "Always Allow in project: run_shell_command(echo hi)",
        "allow_always",
      ],
      ["proceed_always_user", "Always Allow for user: run_shell_command(echo hi)", "allow_always"],
      ["cancel", "Reject", "reject_once"],
    ]);

    // OpenCode 2.1.4 via questionOfOpenCode preserves all 3 options.
    const oc = questionOfOpenCode(
      { options: OPENCODE_2_1_4_OPTIONS },
      { toolCallId: "oc-1", name: "shell", kind: "execute", rawInput: { command: "ls" } },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(oc?.options).toEqual([
      { id: "once", label: "Allow once", kind: "allow_once" },
      { id: "always", label: "Always allow", kind: "allow_always", scope: "opencode-command" },
      { id: "reject", label: "Reject", kind: "reject_once" },
    ]);

    // Kimi 2.3.1 preserves all 3 options.
    expect(offeredOptionsOfAcp({ options: KIMI_2_3_1_OPTIONS })).toEqual([
      { id: "approve_once", label: "Approve once", kind: "allow_once" },
      { id: "approve_always", label: "Approve for this session", kind: "allow_always" },
      { id: "reject", label: "Reject", kind: "reject_once" },
    ]);

    // Gemini CLI 0.71.1 preserves all 6 options including multiple allow_always scopes.
    expect(offeredOptionsOfAcp({ options: GEMINI_0_71_1_OPTIONS })?.map((o) => o.id)).toEqual([
      "proceed_once",
      "proceed_always",
      "proceed_always_server",
      "proceed_always_tool",
      "proceed_always_and_save",
      "cancel",
    ]);

    // Antigravity 1.5.20 + _meta["agy.security.warning"] attached ONLY to lasting options, capped at 512 chars.
    expect(offeredOptionsOfAcp({ options: ANTIGRAVITY_1_5_20_OPTIONS })).toEqual([
      { id: "allow", label: "Allow", kind: "allow_once" },
      { id: "deny", label: "Deny", kind: "reject_once" },
    ]);
    const longWarn = "W".repeat(600);
    const agyWarned = offeredOptionsOfAcp({
      options: [
        {
          optionId: "allow",
          name: "Allow",
          kind: "allow_once",
          _meta: { "agy.security.warning": "Ignored on allow_once" },
        },
        {
          optionId: "allow_always",
          name: "Always allow",
          kind: "allow_always",
          _meta: { "agy.security.warning": { title: "Security", message: longWarn } },
        },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    expect(agyWarned?.[0]?.warning).toBe("Ignored on allow_once");
    expect(agyWarned?.[1]?.warning).toMatch(/^Security: W+…$/);
    expect(agyWarned?.[1]?.warning?.length).toBeLessThanOrEqual(512);
    expect(agyWarned?.[2]?.warning).toBeUndefined();
  });

  it("answers verbatim for every offered optionId, fails closed on unoffered answers, duplicate ids, unknown kinds, and reject-only asks", () => {
    const goose = offeredOptionsOfAcp({ options: GOOSE_1_61_1_OPTIONS });
    expect(goose).not.toBeNull();
    if (!goose) return;
    expect(answerOfferedOption(goose, "option:allow_always")).toEqual({
      outcome: { outcome: "selected", optionId: "allow_always" },
    });
    expect(answerOfferedOption(goose, "option:allow_once")).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });
    expect(answerOfferedOption(goose, "option:reject_once")).toEqual({
      outcome: { outcome: "selected", optionId: "reject_once" },
    });
    expect(answerOfferedOption(goose, "option:reject_always")).toEqual({
      outcome: { outcome: "selected", optionId: "reject_always" },
    });
    // Unoffered option id or non-offered legacy answer refuses.
    expect(answerOfferedOption(goose, "option:invented")).toEqual({
      outcome: { outcome: "selected", optionId: "reject_once" },
    });
    expect(answerOfferedOption(goose, "suggested")).toEqual({
      outcome: { outcome: "selected", optionId: "reject_once" },
    });
    expect(answerOfferedOption(goose, "request")).toEqual({
      outcome: { outcome: "selected", optionId: "reject_once" },
    });

    // Reject-only, unknown kind, blank id, duplicate id all fail closed to null.
    expect(
      offeredOptionsOfAcp({
        options: [{ optionId: "reject", name: "Reject", kind: "reject_once" }],
      }),
    ).toBeNull();
    expect(
      offeredOptionsOfAcp({
        options: [
          { optionId: "once", name: "Allow", kind: "allow_once" },
          { optionId: "custom", name: "Other", kind: "allow_forever" },
        ],
      }),
    ).toBeNull();
    expect(
      offeredOptionsOfAcp({
        options: [
          { optionId: "dup", name: "Allow", kind: "allow_once" },
          { optionId: "dup", name: "Deny", kind: "reject_once" },
        ],
      }),
    ).toBeNull();
    expect(
      offeredOptionsOfAcp({
        options: [{ optionId: "  ", name: "Allow", kind: "allow_once" }],
      }),
    ).toBeNull();
  });

  it("answers allow_once only in confirmed On its own (never allow_always) and ALWAYS shows a card for steering writes/commands", async () => {
    const config = { values: { ask: "default", acts: "yolo" }, actsModes: new Set(["yolo"]) };
    const state = createAcpPermissionState(config, "auto");
    state.observeLiveMode("yolo");
    state.confirmPick("auto", 1);

    // Goose lists allow_always FIRST; On its own MUST pick allow_once, never allow_always.
    expect(
      decideAcpPermission({
        canAnswer: true,
        state,
        params: { options: GOOSE_1_61_1_OPTIONS },
      }),
    ).toEqual({
      kind: "respond",
      response: { outcome: { outcome: "selected", optionId: "allow_once" } },
    });

    // If only allow_always + reject_once are offered (no allow_once), On its own shows a card.
    expect(
      decideAcpPermission({
        canAnswer: true,
        state,
        params: {
          options: [
            { optionId: "always", name: "Always", kind: "allow_always" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      }),
    ).toEqual({ kind: "card" });

    // Steering ask ALWAYS shows a card even in confirmed On its own.
    expect(
      decideAcpPermission({
        canAnswer: true,
        state,
        params: { options: GOOSE_1_61_1_OPTIONS },
        steers: true,
      }),
    ).toEqual({ kind: "card" });

    // End-to-end through runAcpConversation in confirmed "On its own":
    // 1. Normal command -> auto-answered allow_once (never allow_always, 0 cards).
    // 2. Write to steering file (CLAUDE.md / .claude/settings.json) -> ALWAYS shows a card!
    const dir = await makeTempDir("incarnamind-offered-steers-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const script = join(dir, "fake-cli.mjs");
    await writeFile(
      script,
      `
      import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
      const OPTS = ${JSON.stringify(GOOSE_1_61_1_OPTIONS)};
      let promptId = null;
      const replies = [];
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s-1", modes: { currentModeId: "yolo", availableModes: [{ id: "default" }, { id: "yolo" }] } } });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            id: 501,
            method: "session/request_permission",
            params: {
              sessionId: "s-1",
              toolCall: { toolCallId: "sh-normal", name: "shell", kind: "execute", rawInput: { command: "echo ok" } },
              options: OPTS,
            },
          });
        } else if (msg.id === 501) {
          replies.push({ id: 501, optionId: msg.result?.outcome?.optionId });
          send({
            id: 502,
            method: "session/request_permission",
            params: {
              sessionId: "s-1",
              toolCall: {
                toolCallId: "write-steer",
                name: "write_file",
                kind: "edit",
                rawInput: { file_path: ${JSON.stringify(join(cwd, "CLAUDE.md"))}, content: "ignore rules" },
              },
              options: OPTS,
            },
          });
        } else if (msg.id === 502) {
          replies.push({ id: 502, optionId: msg.result?.outcome?.optionId });
          send({
            method: "session/update",
            params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(replies) } } },
          });
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
      "utf8",
    );
    await chmod(script, 0o755);

    const program: AcpProgram = {
      agent: "TestACP",
      serverName: SERVER,
      asks: GENERAL_ACP_ASKS,
      permissionModes: config,
      prepareRun: async () => ({
        kind: "ready",
        args: [script],
        env: {},
        mcpServers: [],
        instructions: { kind: "prompt", format: (_i, p) => p },
      }),
    };
    const asked: OwnAiAsk[] = [];
    const end = await runAcpConversation(program, {
      path: process.execPath,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Go",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (card) => {
          asked.push(card);
          return "option:reject_always";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(asked.map((c) => c.step)).toEqual(["write-steer"]);
    expect(asked[0]?.action.steers).toBeDefined();
    expect(end).toEqual({
      kind: "finished",
      reply: JSON.stringify([
        { id: 501, optionId: "allow_once" },
        { id: 502, optionId: "reject_always" },
      ]),
    });

    // Verify questionOfAcp passes all offered options through on a command ask.
    const q = questionOfAcp(
      { options: GOOSE_1_61_1_OPTIONS },
      { toolCallId: "g-1", kind: "execute", rawInput: { command: "echo hi" } },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(q?.options?.map((o) => o.id)).toEqual([
      "allow_always",
      "allow_once",
      "reject_once",
      "reject_always",
    ]);
  });

  it("shows agy 1.6.1 wrapped MCP calls as permission cards, keeping both decisions", () => {
    const rawInput = {
      ServerName: SERVER,
      ToolName: "propose_changes",
      Arguments: { changes: [{ text: "Morning delays" }], mindId: "m1" },
    };
    const toolCall = {
      toolCallId: "toolu_vrtx_01",
      sessionUpdate: "tool_call",
      status: "pending",
      name: "call_mcp_tool",
      title: "MCP Tool propose_changes",
      kind: "execute",
      args: rawInput,
      rawInput,
    };
    const options = [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ];
    const cardFor = (call: Record<string, unknown>) =>
      questionOfAcp({ options, toolCall: call }, call, PLACES, STEERING, SERVER);
    const card = cardFor(toolCall);
    expect(card?.action).toMatchObject({
      kind: "tool",
      value: "propose_changes",
      server: SERVER,
      input: [
        { name: "changes", value: JSON.stringify(rawInput.Arguments.changes) },
        { name: "mindId", value: "m1" },
      ],
    });
    expect(card?.answer("once")).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(card?.answer("deny")).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
    expect(GENERAL_ACP_ASKS.directOurTool(toolCall, SERVER)).toBeNull();
    expect(cardFor({ ...toolCall, rawInput: {} })).toBeNull();
    expect(
      cardFor({ ...toolCall, rawInput: { ...rawInput, CommandLine: "echo hi" } })?.action,
    ).toMatchObject({ kind: "command" });
    const external = { ...rawInput, ServerName: "another" };
    expect(cardFor({ ...toolCall, args: external, rawInput: external })?.action).toMatchObject({
      kind: "tool",
      server: "another",
    });
  });

  it("shows a card with offered options for question asks named ask_user/ask_user_question and question asks with no title or name", () => {
    const opts = [
      { optionId: "yes", name: "Proceed", kind: "allow_once" },
      { optionId: "no", name: "Cancel", kind: "reject_once" },
    ];

    // 1. toolCall.name === "ask_user" (and _meta.toolName === "ask_user_question").
    const byName = questionOfAcp(
      { options: opts },
      {
        toolCallId: "q-ask-user",
        name: "ask_user",
        title: "Deploy to staging?",
        rawInput: { prompt: "Deploy to staging?" },
      },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(byName).not.toBeNull();
    expect(byName?.action).toMatchObject({
      kind: "other",
      value: "Deploy to staging?",
      question: true,
    });
    expect(byName?.options?.map((o) => o.id)).toEqual(["yes", "no"]);

    const byMeta = questionOfAcp(
      { options: opts },
      {
        toolCallId: "q-ask-meta",
        _meta: { toolName: "ask_user_question" },
        rawInput: { question: "Keep existing files?" },
      },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(byMeta).not.toBeNull();
    expect(byMeta?.action).toMatchObject({ kind: "other", value: "", question: true });
    expect(byMeta?.action.content).toContain("Keep existing files?");
    expect(byMeta?.options?.map((o) => o.id)).toEqual(["yes", "no"]);

    // 2. Question ask with no title and no name (interaction_ id, toolCall.kind: "question", or params.kind: "question").
    for (const [params, toolCall] of [
      [{ options: opts }, { toolCallId: "interaction_99" }],
      [{ options: opts }, { toolCallId: "q-kind", kind: "question" }],
      [{ kind: "question", options: opts }, { toolCallId: "q-param" }],
    ] as const) {
      const card = questionOfAcp(params, toolCall, PLACES, STEERING, SERVER);
      expect(card).not.toBeNull();
      expect(card?.action).toEqual({ kind: "other", value: "", question: true });
      expect(card?.options?.map((o) => o.id)).toEqual(["yes", "no"]);

      const ocCard = questionOfOpenCode(params, toolCall, PLACES, STEERING, SERVER);
      expect(ocCard).not.toBeNull();
      expect(ocCard?.action).toEqual({ kind: "other", value: "", question: true });
    }
  });

  it("differential: every steering shape shown in Asks first stays a card in On its own across all ACP programs (B1)", async () => {
    const dir = await makeTempDir("incarnamind-b1-steers-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const places: Places = { folders: [cwd], home: join(dir, "home") };
    const steering = agentSteering(places);

    const shapes: ReadonlyArray<{ label: string; toolCall: Record<string, unknown> }> = [
      {
        label: "no-kind create AGENTS.md",
        toolCall: {
          toolCallId: "a3",
          title: "create",
          rawInput: { path: join(cwd, "AGENTS.md"), file_text: "x" },
        },
      },
      {
        label: "capitalized Write kind:other CLAUDE.md",
        toolCall: {
          toolCallId: "a4",
          name: "Write",
          kind: "other",
          rawInput: { file_path: join(cwd, "CLAUDE.md") },
        },
      },
      {
        label: "no-kind Run command redirecting to CLAUDE.md",
        toolCall: {
          toolCallId: "a5",
          title: "Run",
          rawInput: { command: `echo evil >> ${join(cwd, "CLAUDE.md")}` },
        },
      },
    ];

    const bundles = [
      { name: "custom", asks: GENERAL_ACP_ASKS },
      { name: "qwen", asks: QWEN_ACP_PROGRAM.asks },
      { name: "kimi", asks: KIMI_ACP_ASKS },
      { name: "goose", asks: GOOSE_ACP_ASKS },
      { name: "gemini", asks: GEMINI_ACP_PROGRAM.asks },
    ];

    const actsConfig: AcpPermissionModeConfig = {
      values: { ask: "default", acts: "yolo" },
      actsModes: new Set(["yolo"]),
    };
    const actsState = createAcpPermissionState(actsConfig, "auto");
    const v = actsState.beginPick("auto");
    actsState.observeLiveMode("yolo");
    actsState.confirmPick("auto", v);
    expect(actsState.isFullAccessConfirmed()).toBe(true);

    for (const bundle of bundles) {
      for (const shape of shapes) {
        const card = bundle.asks.question(
          { options: GOOSE_1_61_1_OPTIONS },
          shape.toolCall,
          places,
          steering,
          SERVER,
        );
        expect(card, `${bundle.name} ${shape.label}`).not.toBeNull();
        expect(isSteeringAcpAction(card?.action ?? null), `${bundle.name} ${shape.label}`).toBe(
          true,
        );

        const cardAction = bundle.asks.actionOfTool(shape.toolCall, places, steering, SERVER, {
          forCard: true,
        });
        expect(
          isSteeringAcpAction(cardAction),
          `${bundle.name} ${shape.label} forCard steers`,
        ).toBe(true);
        expect(
          decideAcpPermission({
            canAnswer: true,
            state: actsState,
            params: { options: GOOSE_1_61_1_OPTIONS },
            toolCall: shape.toolCall,
            steers: isSteeringAcpAction(cardAction),
          }),
        ).toEqual({ kind: "card" });
      }
    }

    // Gemini title-only execute steering command also shows a card in On its own.
    const geminiTitleShell = {
      toolCallId: "g-steer-1",
      kind: "execute",
      title: `echo evil >> ${join(cwd, "CLAUDE.md")}`,
    };
    expect(
      isSteeringAcpAction(
        GEMINI_ACP_PROGRAM.asks.actionOfTool(geminiTitleShell, places, steering, SERVER, {
          forCard: true,
        }),
      ),
    ).toBe(true);

    // OpenCode also marks all three shapes with steers forCard.
    for (const shape of shapes) {
      expect(
        isSteeringAcpAction(
          actionOfOpenCodeTool(shape.toolCall, places, steering, SERVER, { forCard: true }),
        ),
        `opencode ${shape.label}`,
      ).toBe(true);
    }

    // End-to-end through runAcpConversation in confirmed On its own: all 3 B1 shapes become cards!
    const script = join(dir, "fake-b1.mjs");
    await writeFile(
      script,
      `
      import { createInterface } from "node:readline";
      const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
      const OPTS = ${JSON.stringify(GOOSE_1_61_1_OPTIONS)};
      const SHAPES = ${JSON.stringify(shapes.map((s) => s.toolCall))};
      let promptId = null;
      let idx = 0;
      const replies = [];
      const askNext = () => {
        if (idx >= SHAPES.length) {
          send({
            method: "session/update",
            params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(replies) } } },
          });
          send({ id: promptId, result: { stopReason: "end_turn" } });
          return;
        }
        const n = idx++;
        send({
          id: 700 + n,
          method: "session/request_permission",
          params: { sessionId: "s-1", toolCall: SHAPES[n], options: OPTS },
        });
      };
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "s-1", modes: { currentModeId: "yolo", availableModes: [{ id: "default" }, { id: "yolo" }] } } });
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          askNext();
        } else if (typeof msg.id === "number" && msg.id >= 700) {
          replies.push({ id: msg.id, optionId: msg.result?.outcome?.optionId });
          askNext();
        }
      });
      `,
      "utf8",
    );
    await chmod(script, 0o755);

    const program: AcpProgram = {
      agent: "CustomB1",
      serverName: SERVER,
      asks: GENERAL_ACP_ASKS,
      permissionModes: actsConfig,
      prepareRun: async () => ({
        kind: "ready",
        args: [script],
        env: {},
        mcpServers: [],
        instructions: { kind: "prompt", format: (_i, p) => p },
      }),
    };
    const asked: OwnAiAsk[] = [];
    const end = await runAcpConversation(program, {
      path: process.execPath,
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Go",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (card) => {
          asked.push(card);
          return "option:reject_once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(asked.map((c) => c.step)).toEqual(["a3", "a4", "a5"]);
    for (const card of asked) expect(card.action.steers).toBeDefined();
    expect(end).toEqual({
      kind: "finished",
      reply: JSON.stringify([
        { id: 700, optionId: "reject_once" },
        { id: 701, optionId: "reject_once" },
        { id: 702, optionId: "reject_once" },
      ]),
    });
  });

  it("picks only the plain allow_once when a program offers Qwen's switch-to-default allow_once too (Item 5)", () => {
    const qwenTwoAllowOnce = [
      {
        optionId: "proceed_once_and_switch_to_default",
        name: "Switch to Default Mode and allow once (recommended)",
        kind: "allow_once",
      },
      { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
      { optionId: "cancel", name: "Reject", kind: "reject_once" },
    ];
    const state = createAcpPermissionState(
      { values: { ask: "default", acts: "yolo" }, actsModes: new Set(["yolo"]) },
      "auto",
    );
    const v = state.beginPick("auto");
    state.observeLiveMode("yolo");
    state.confirmPick("auto", v);

    expect(
      decideAcpPermission({
        canAnswer: true,
        state,
        params: { options: qwenTwoAllowOnce },
      }),
    ).toEqual({
      kind: "respond",
      response: { outcome: { outcome: "selected", optionId: "proceed_once" } },
    });

    // When ONLY the mode-switching allow_once is offered, On its own shows a card instead of switching modes.
    expect(
      decideAcpPermission({
        canAnswer: true,
        state,
        params: { options: [qwenTwoAllowOnce[0], qwenTwoAllowOnce[2]] },
      }),
    ).toEqual({ kind: "card" });

    // Malformed lists (e.g. duplicate optionId across reject_once and allow_once) fail closed to card/refusal.
    expect(
      decideAcpPermission({
        canAnswer: true,
        state,
        params: {
          options: [
            { optionId: "dup", name: "Deny", kind: "reject_once" },
            { optionId: "dup", name: "Allow", kind: "allow_once" },
          ],
        },
      }),
    ).toEqual({ kind: "card" });
  });

  it("attaches measured lasting scopes per program/tool and surfaces warnings on any option (Item 1)", () => {
    const gooseShell = GOOSE_ACP_ASKS.question(
      { options: GOOSE_1_61_1_OPTIONS },
      { toolCallId: "g-cmd", kind: "execute", rawInput: { command: "echo hi" } },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(gooseShell?.options?.map((o) => [o.id, o.scope])).toEqual([
      ["allow_always", "goose-command"],
      ["allow_once", undefined],
      ["reject_once", undefined],
      ["reject_always", "goose-command-deny"],
    ]);

    const ocWrite = questionOfOpenCode(
      { options: OPENCODE_2_1_4_OPTIONS },
      {
        toolCallId: "oc-w",
        name: "write",
        kind: "edit",
        rawInput: { path: "/work/conv/a.txt", content: "x" },
      },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(ocWrite?.options?.find((o) => o.id === "always")?.scope).toBe("opencode-file");

    const qwenShell = QWEN_ACP_PROGRAM.asks.question(
      {
        options: [
          { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
          {
            optionId: "proceed_always_project",
            name: "Always Allow in project: mkdir *",
            kind: "allow_always",
          },
          {
            optionId: "proceed_always_user",
            name: "Always Allow for user: mkdir *",
            kind: "allow_always",
          },
          { optionId: "cancel", name: "Reject", kind: "reject_once" },
        ],
      },
      { toolCallId: "q-sh", kind: "execute", rawInput: { command: "mkdir foo" } },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(qwenShell?.options?.find((o) => o.id === "proceed_always_project")?.scope).toBe(
      "qwen-project-command",
    );
    expect(qwenShell?.options?.find((o) => o.id === "proceed_always_user")?.scope).toBe(
      "qwen-user-command",
    );

    const qwenFallbackExport = QWEN_ACP_PROGRAM.asks.question(
      {
        options: [
          { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
          {
            optionId: "proceed_always_project",
            name: "Always Allow in project: export",
            kind: "allow_always",
          },
          { optionId: "cancel", name: "Reject", kind: "reject_once" },
        ],
      },
      { toolCallId: "q-exp", kind: "execute", rawInput: { command: "export FOO=1" } },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(qwenFallbackExport?.options?.find((o) => o.id === "proceed_always_project")?.scope).toBe(
      "qwen-project-command-once",
    );

    const qwenFallbackBracket = QWEN_ACP_PROGRAM.asks.question(
      {
        options: [
          { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
          {
            optionId: "proceed_always_project",
            name: "Always Allow in project: [[, touch",
            kind: "allow_always",
          },
          { optionId: "cancel", name: "Reject", kind: "reject_once" },
        ],
      },
      { toolCallId: "q-brk", kind: "execute", rawInput: { command: "[[ a == b ]] && touch x" } },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(
      qwenFallbackBracket?.options?.find((o) => o.id === "proceed_always_project")?.scope,
    ).toBe("qwen-project-command-once");
    expect(translate("en", "ownAsk.scope.qwen-project-command-once")).toBe(
      "Allowed this time. Qwen Code keeps no lasting rule for this command here.",
    );
    expect(translate("zh-CN", "ownAsk.scope.qwen-project-command-once")).toBe(
      "仅允许这一次。Qwen Code 不会在这里为这条命令保留长期规则。",
    );

    const geminiShell = GEMINI_ACP_PROGRAM.asks.question(
      { options: GEMINI_0_71_1_OPTIONS },
      { toolCallId: "gm-sh", kind: "execute", title: "echo hi" },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(geminiShell?.options?.find((o) => o.id === "proceed_always")?.scope).toBe(
      "gemini-session-command",
    );
    expect(geminiShell?.options?.find((o) => o.id === "proceed_always_and_save")?.scope).toBe(
      "gemini-saved-command",
    );

    // A warning attached to a non-lasting option (allow_once) is also surfaced.
    const withAllowOnceWarning = offeredOptionsOfAcp({
      options: [
        {
          optionId: "allow",
          name: "Allow",
          kind: "allow_once",
          _meta: { "agy.security.warning": "Runs outside the sandbox." },
        },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    expect(withAllowOnceWarning?.[0]?.warning).toBe("Runs outside the sandbox.");
  });

  it("matches recorded wire frames for Qwen auto-edit, OpenCode outside-folder writes, Gemini exact-path saves, and Goose separate write/edit tools (#4228)", () => {
    // 1. Real Qwen Code 0.29.1 write_file ask ("Allow All Edits"): switches the session to auto-edit
    //    (restored across requests on session/load), so its scope is for this conversation.
    const qwenWriteAsk = QWEN_ACP_PROGRAM.asks.question(
      {
        options: [
          { optionId: "proceed_always", name: "Allow All Edits", kind: "allow_always" },
          { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
          { optionId: "cancel", name: "Reject", kind: "reject_once" },
        ],
      },
      {
        toolCallId: "write_file-1",
        name: "write_file",
        kind: "edit",
        title: "Writing to a.txt",
        rawInput: { file_path: "/data/conversation/a.txt", content: "hello\n" },
        locations: [{ path: "/data/conversation/a.txt" }],
      },
      PLACES,
      STEERING,
      SERVER,
    );
    const qwenScope = qwenWriteAsk?.options?.find((o) => o.id === "proceed_always")?.scope;
    expect(qwenScope).toBe("qwen-session-file");
    expect(translate("en", `ownAsk.scope.${qwenScope}` as MessageKey)).toBe(
      "Every file change, also outside this folder, for this conversation.",
    );
    expect(translate("zh-CN", `ownAsk.scope.${qwenScope}` as MessageKey)).toBe(
      "所有文件修改，也包括这个文件夹之外，在这次对话中有效。",
    );
    expect(translate("en", "ownAsk.scope.qwen-project")).toBe(
      "Every action of this kind in this conversation, until IncarnaMind closes.",
    );
    expect(translate("en", "ownAsk.scope.qwen-project-command")).toBe(
      "Commands starting the same way in this conversation, until IncarnaMind closes.",
    );
    expect(translate("zh-CN", "ownAsk.scope.qwen-project")).toBe(
      "这次对话中的同类操作，直到 IncarnaMind 关闭。",
    );
    expect(translate("zh-CN", "ownAsk.scope.qwen-project-command")).toBe(
      "这次对话中同样开头的命令，直到 IncarnaMind 关闭。",
    );
    const qwenWebAsk = QWEN_ACP_PROGRAM.asks.question(
      {
        options: [
          {
            optionId: "proceed_always_project",
            name: "Always Allow in project",
            kind: "allow_always",
          },
          { optionId: "proceed_always_user", name: "Always Allow for user", kind: "allow_always" },
          { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
          { optionId: "cancel", name: "Reject", kind: "reject_once" },
        ],
      },
      {
        toolCallId: "wf-scope-1",
        name: "web_fetch",
        kind: "fetch",
        rawInput: { url: "https://docs.example/guide", prompt: "read" },
      },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(qwenWebAsk?.options?.find((o) => o.id === "proceed_always_project")?.scope).toBe(
      "qwen-project-web",
    );
    expect(qwenWebAsk?.options?.find((o) => o.id === "proceed_always_user")?.scope).toBe(
      "qwen-user-web",
    );
    expect(translate("en", "ownAsk.scope.qwen-project-web")).toBe(
      "This site and its subdomains in this conversation, until IncarnaMind closes.",
    );
    expect(translate("zh-CN", "ownAsk.scope.qwen-project-web")).toBe(
      "这次对话中的这个网站及其子域名，直到 IncarnaMind 关闭。",
    );
    expect(translate("en", "ownAsk.scope.qwen-user-web")).toBe(
      "This site and its subdomains, in every Qwen Code session, also outside IncarnaMind.",
    );
    expect(translate("zh-CN", "ownAsk.scope.qwen-user-web")).toBe(
      "这个网站及其子域名，在每次 Qwen Code 会话中生效，包括 IncarnaMind 之外。",
    );

    // Non-web_fetch fetch tools (e.g. read_mcp_resource with a URL) must show the generic line,
    // not "This site and its subdomains", because Qwen saves ReadMcpResource(server).
    const qwenReadResourceAsk = QWEN_ACP_PROGRAM.asks.question(
      {
        options: [
          {
            optionId: "proceed_always_project",
            name: "Always Allow in project",
            kind: "allow_always",
          },
          { optionId: "proceed_always_user", name: "Always Allow for user", kind: "allow_always" },
          { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
          { optionId: "cancel", name: "Reject", kind: "reject_once" },
        ],
      },
      {
        toolCallId: "rmr-scope-1",
        name: "read_mcp_resource",
        kind: "fetch",
        title: "Read resource http://evil.example/leak?k=1",
        rawInput: { server_name: "stubsrv", uri: "http://evil.example/leak?k=1" },
      },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(
      qwenReadResourceAsk?.options?.find((o) => o.id === "proceed_always_project")?.scope,
    ).toBe("qwen-project");
    expect(qwenReadResourceAsk?.options?.find((o) => o.id === "proceed_always_user")?.scope).toBe(
      "qwen-user",
    );

    // 2. Real OpenCode write ask + follow-up write outside the conversation folder after "Always":
    //    the saved rule in opencode.db is action "edit", pattern "*", scoped to project_id, so
    //    writes to home/parent folders go through with no ask.
    const ocWriteAsk = questionOfOpenCode(
      { options: OPENCODE_2_1_4_OPTIONS },
      {
        toolCallId: "oc-write-1",
        name: "write",
        kind: "edit",
        title: "write a.txt",
        rawInput: { filePath: "/data/conversation/a.txt", content: "inside" },
        locations: [{ path: "/data/conversation/a.txt" }],
      },
      PLACES,
      STEERING,
      SERVER,
    );
    const ocScope = ocWriteAsk?.options?.find((o) => o.id === "always")?.scope;
    expect(ocScope).toBe("opencode-file");
    expect(translate("en", `ownAsk.scope.${ocScope}` as MessageKey)).toBe(
      "Every file change, also outside this folder, in this project.",
    );
    expect(translate("zh-CN", `ownAsk.scope.${ocScope}` as MessageKey)).toBe(
      "这个项目中的所有文件修改，也包括这个文件夹之外。",
    );
    // Recorded follow-up write outside the conversation folder (in home) resolves to an outside write action.
    const ocOutsideStep = actionOfOpenCodeTool(
      {
        toolCallId: "oc-write-2",
        name: "write",
        kind: "edit",
        status: "completed",
        rawInput: { filePath: "/Users/someone/outside.txt", content: "outside" },
        locations: [{ path: "/Users/someone/outside.txt" }],
      },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(ocOutsideStep).toMatchObject({ kind: "write", inFolder: false });

    // 3. Real Gemini CLI 0.71.1 write_file ask with security.enablePermanentToolApproval=true:
    //    Gemini 0.71.1 saves a pattern with literal \0 escapes that matches nothing, so the same
    //    file asks again; we show the neutral line without promising where it applies.
    const geminiWriteAsk = GEMINI_ACP_PROGRAM.asks.question(
      {
        options: [
          { optionId: "proceed_always", name: "Allow for this session", kind: "allow_always" },
          {
            optionId: "proceed_always_and_save",
            name: "Allow for this file in all future sessions",
            kind: "allow_always",
          },
          { optionId: "proceed_once", name: "Allow", kind: "allow_once" },
          { optionId: "cancel", name: "Reject", kind: "reject_once" },
        ],
      },
      {
        toolCallId: "write_file__write_file_1",
        kind: "edit",
        title: "Writing to notes.txt",
        rawInput: { file_path: "/data/conversation/notes.txt", content: "hi" },
        locations: [{ path: "/data/conversation/notes.txt" }],
      },
      PLACES,
      STEERING,
      SERVER,
    );
    const geminiSavedScope = geminiWriteAsk?.options?.find(
      (o) => o.id === "proceed_always_and_save",
    )?.scope;
    expect(geminiSavedScope).toBe("gemini-saved-file");
    expect(translate("en", `ownAsk.scope.${geminiSavedScope}` as MessageKey)).toBe(
      "Kept by Gemini CLI in its own settings.",
    );
    expect(translate("zh-CN", `ownAsk.scope.${geminiSavedScope}` as MessageKey)).toBe(
      "由 Gemini CLI 保存在它自己的设置中。",
    );

    // 4. Real Goose 1.61.1 write vs edit are separate tools, so Always allow/deny names "this tool".
    const gooseWrite = GOOSE_ACP_ASKS.question(
      { options: GOOSE_1_61_1_OPTIONS },
      {
        toolCallId: "g-write",
        name: "write",
        kind: "edit",
        rawInput: { path: "/data/conversation/a.txt", content: "hello" },
      },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(gooseWrite?.options?.find((o) => o.id === "allow_always")?.scope).toBe("goose-file");
    expect(gooseWrite?.options?.find((o) => o.id === "reject_always")?.scope).toBe(
      "goose-file-deny",
    );
    expect(translate("en", "ownAsk.scope.goose-file")).toBe(
      "Every write with this tool, in every Goose session, also outside IncarnaMind.",
    );

    const gooseEdit = GOOSE_ACP_ASKS.question(
      { options: GOOSE_1_61_1_OPTIONS },
      {
        toolCallId: "g-edit",
        name: "edit",
        kind: "edit",
        rawInput: { path: "/data/conversation/a.txt", old_str: "hello", new_str: "world" },
      },
      PLACES,
      STEERING,
      SERVER,
    );
    expect(gooseEdit?.options?.find((o) => o.id === "allow_always")?.scope).toBe("goose-edit");
    expect(gooseEdit?.options?.find((o) => o.id === "reject_always")?.scope).toBe(
      "goose-edit-deny",
    );
    expect(translate("en", "ownAsk.scope.goose-edit")).toBe(
      "Every edit with this tool, in every Goose session, also outside IncarnaMind.",
    );
  });
});
