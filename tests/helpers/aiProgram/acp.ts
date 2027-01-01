/** The stand-in program talking ACP v1, as OpenCode 2.4.2, Qwen Code 0.29.1 and Goose 1.61.1 each do. */
import { join } from "node:path";
import { ProgramProcess, type Wire } from "./process";
import { type Desk, type Started, Talk, type Tools, toolsOf, wireFor } from "./talk";
import type { Answer } from "./toolLine";

interface Dialect {
  version: string;
  info: string;
  capabilities: object;
  /** How it names a call of one of IncarnaMind's Tools. */
  ourCall(tool: string): object;
  /** What a session is opened with, besides its id. */
  session(started: Started): object;
  /** Recorded without a network (#5179): what it says in a request, and whether it ever gives up. */
  offline(): { updates: object[]; error?: object };
  /** Why it opens no session, signed out, where that was recorded. */
  signedOut?: object;
  /** What its other commands print. */
  prints?(started: Started): object | null;
}

/** Assumed: no program was recorded at its limit, nor signed out in the middle of its work. */
const ASSUMED = {
  limit: "Rate limit exceeded (429)",
  "signed-out": "Authentication required",
};

const OPENCODE_TRIES = [2, 3, 4].flatMap((attempt) =>
  [
    {
      attempt,
      nextRetryAt: "2026-12-25T01:04:27.989Z",
      error: {
        type: "provider.transport",
        message:
          "Can't reach opencode.ai. Check the network connection. (getaddrinfo ENOTFOUND opencode.ai)",
      },
    },
    null,
  ].map((retry) => ({
    sessionUpdate: "session_info_update",
    _meta: { "opencode/retry": retry },
  })),
);

const QWEN_TRY = {
  v: 1,
  kind: "request",
  executionId: "execution-1",
  sessionId: "session-1",
  promptId: "session-1########1",
  model: "gpt-5.5",
  startedAt: 1798160711348,
};
const QWEN_ENDS = { endedAt: 1798160714861, durationMs: 3513, outcome: "error" };
const QWEN_TRIES = [1, 2, 3].flatMap(() =>
  [
    { ...QWEN_TRY, phase: "started" },
    { ...QWEN_TRY, phase: "ended", ...QWEN_ENDS },
  ].map((executionLifecycle) => ({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "" },
    _meta: { executionLifecycle },
  })),
);

const GOOSE_OFFLINE =
  "Network error: Could not connect to api.openai.com — check your network connection and try again.\n\nPlease resend your message to try again.";

const RULES = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "write", resource: "*", effect: "ask" },
  { action: "edit", resource: "*", effect: "ask" },
  { action: "shell", resource: "*", effect: "ask" },
];

const config = ({ env }: Started) => JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}");

const DIALECTS = {
  opencode: {
    version: "opencode v2.4.2",
    info: "opencode",
    capabilities: {
      loadSession: true,
      sessionCapabilities: { resume: {}, delete: {} },
      _meta: { "opencode/child-session-updates": true },
    },
    offline: () => ({ updates: OPENCODE_TRIES }),
    ourCall: (tool) => ({
      name: `incarnamind_note_${tool}`,
      title: `incarnamind_note_${tool}`,
      kind: "other",
    }),
    session(started) {
      const mode = config(started).default_agent ?? "build";
      const model = "test-provider/sol-2";
      return {
        configOptions: [
          {
            id: "model",
            category: "model",
            type: "select",
            currentValue: model,
            options: [{ value: model, name: "Sol 2" }],
          },
          {
            id: "mode",
            category: "mode",
            type: "select",
            currentValue: mode,
            options: [{ value: mode, name: mode }],
          },
        ],
      };
    },
    prints(started) {
      if (started.args[0] !== "debug") return null;
      const given = config(started);
      if (started.args[1] === "config")
        return [
          {
            type: "directory",
            path:
              started.env.OPENCODE_CONFIG_DIR ||
              join(started.env.XDG_CONFIG_HOME ?? "", "opencode"),
          },
          { type: "document", info: given },
        ];
      const agent = (id: string, permissions: object[]) => ({
        id,
        name: id,
        request: {},
        mode: "primary",
        hidden: false,
        permissions,
      });
      const more: [string, { permissions?: object[] }][] = Object.entries(given.agents ?? {});
      return [
        agent("build", RULES),
        ...more.map(([id, { permissions = [] }]) =>
          agent(id, [...RULES, ...(given.permissions ?? []), ...permissions]),
        ),
      ];
    },
  },
  "qwen-code": {
    version: "0.29.1",
    info: "qwen-code",
    capabilities: { loadSession: true },
    offline: () => ({ updates: QWEN_TRIES }),
    signedOut: { code: -32000, message: "Authentication required" },
    ourCall: (tool) => ({ name: `mcp__incarnamind-note__${tool}`, title: tool, kind: "other" }),
    session: () => ({
      models: {
        currentModelId: "qwen3.5-plus",
        availableModels: [{ modelId: "qwen3.5-plus", name: "Qwen 3.5 Plus" }],
      },
      modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
    }),
  },
  goose: {
    version: "1.61.1",
    info: "goose",
    capabilities: { loadSession: true },
    offline: () => ({
      updates: [
        {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: GOOSE_OFFLINE },
          messageId: "msg_1",
          _meta: { goose: { created: 1798160715, messageId: "msg_1" } },
        },
      ],
      error: { code: -32603, message: GOOSE_OFFLINE, data: { reason: "turn_failed" } },
    }),
    signedOut: {
      code: -32603,
      message: "Internal error",
      data: "Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER",
    },
    ourCall: (tool) => ({
      title: tool,
      kind: "other",
      _meta: {
        goose: {
          toolCall: { toolName: `incarnamind_note__${tool}`, extensionName: "incarnamind_note" },
        },
      },
    }),
    session: () => ({
      modes: { currentModeId: "approve", availableModes: [{ id: "approve", name: "Approve" }] },
    }),
  },
} satisfies Record<string, Dialect>;

const OPTIONS = [
  { optionId: "once", kind: "allow_once", name: "Allow once" },
  { optionId: "reject", kind: "reject_once", name: "Reject" },
];

type Said = { outcome?: { optionId?: string } };
type Asks = (params: object) => { ask: object; answer: Promise<Said> };
const rpc = (message: object) => ({ jsonrpc: "2.0", ...message });

class AcpTalk extends Talk {
  constructor(
    prompt: string,
    wire: Wire,
    desk: Desk,
    tools: Tools,
    private readonly dialect: Dialect,
    readonly sessionId: string,
    private readonly promptId: unknown,
    private readonly asks: Asks,
  ) {
    super(prompt, wire, desk, tools);
  }

  private update(update: object, label: string): Promise<void> {
    const params = { sessionId: this.sessionId, update };
    return this.send(rpc({ method: "session/update", params }), label);
  }

  begin(): Promise<void> {
    return this.update(
      { sessionUpdate: "available_commands_update", availableCommands: [] },
      "commands",
    );
  }

  think(): Promise<void> {
    const content = { type: "text", text: "Which paragraph?" };
    return this.update({ sessionUpdate: "agent_thought_chunk", content }, "thinks");
  }

  async say(text: string): Promise<void> {
    const half = Math.floor(text.length / 2);
    for (const part of [text.slice(0, half), text.slice(half)])
      await this.update(
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: part } },
        "words",
      );
  }

  async ask(command: string): Promise<boolean> {
    const call = {
      toolCallId: "own-1",
      name: "shell",
      title: command,
      kind: "execute",
      rawInput: { command },
    };
    await this.update({ sessionUpdate: "tool_call", ...call, status: "pending" }, "own call");
    const { ask, answer } = this.asks({
      sessionId: this.sessionId,
      toolCall: call,
      options: OPTIONS,
    });
    await this.send(ask, "asks");
    const allowed = (await answer).outcome?.optionId === "once";
    await this.update(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: call.toolCallId,
        status: allowed ? "completed" : "failed",
      },
      "own call ends",
    );
    return allowed;
  }

  protected async callStarts(id: string, name: string, args: object): Promise<void> {
    const call = { toolCallId: id, ...this.dialect.ourCall(name) };
    await this.update(
      { sessionUpdate: "tool_call", ...call, status: "pending", rawInput: {} },
      "call starts",
    );
    await this.update(
      { sessionUpdate: "tool_call_update", ...call, status: "in_progress", rawInput: args },
      "call",
    );
  }

  protected callEnds(id: string, _name: string, _args: object, got: Answer): Promise<void> {
    return this.update(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: id,
        status: got.refused ? "failed" : "completed",
        content: [{ type: "content", content: { type: "text", text: got.text } }],
      },
      "call ends",
    );
  }

  async end(): Promise<void> {
    await this.send(rpc({ id: this.promptId, result: { stopReason: "end_turn" } }), "result");
    this.flush();
  }
}

export const startAcp = (program: keyof typeof DIALECTS) =>
  function start(started: Started, desk: Desk): ProgramProcess {
    const dialect: Dialect = DIALECTS[program];
    if (started.args.includes("--version"))
      return ProgramProcess.printing(`${desk.version() ?? dialect.version}\n`);
    const printed = dialect.prints?.(started);
    if (printed) return ProgramProcess.printing(`${JSON.stringify(printed)}\n`);
    const child = new ProgramProcess();
    let sessions = 0;
    let prompting: unknown = null;
    let talking: AcpTalk | null = null;
    let tools: Promise<Tools> | null = null;
    const asked = new Map<unknown, (answer: Said) => void>();
    const wire = wireFor(desk, child, {
      service(what, message) {
        const answers = "id" in message && !("method" in message);
        const id = answers ? message.id : prompting;
        const starts = id !== prompting;
        const opens = "result" in message && "sessionId" in Object(message.result);
        const { signedOut } = dialect;
        if (starts && (what === "offline" || (what === "signed-out" && signedOut && !opens)))
          return null;
        if (what === "offline") {
          const { updates, error } = dialect.offline();
          if (error && talking) talking.over = true;
          const sessionId = talking?.sessionId;
          const told = updates.map((update) =>
            rpc({ method: "session/update", params: { sessionId, update } }),
          );
          return error ? { says: [...told, rpc({ id, error })] } : { says: told, triesOn: true };
        }
        if (!starts && talking) talking.over = true;
        const assumed = { code: -32603, message: ASSUMED[what] };
        const error = starts && what === "signed-out" ? (signedOut ?? assumed) : assumed;
        return { says: [rpc({ id, error })] };
      },
      stranger: (words) => rpc({ method: "tides/changed", params: { words } }),
    });
    const asks: Asks = (params) => {
      const id = 700 + asked.size;
      const answer = new Promise<Said>((resolve) => asked.set(id, resolve));
      return { ask: rpc({ id, method: "session/request_permission", params }), answer };
    };
    child.hears(async (line) => {
      const { id, method, params = {}, result = {} } = JSON.parse(line);
      const answer = (given: object) => wire.send(rpc({ id, ...given }), `answers ${method}`);
      if (method === undefined) {
        asked.get(id)?.(result);
        asked.delete(id);
      } else if (method === "initialize")
        await answer({
          result: {
            protocolVersion: 1,
            agentInfo: {
              name: dialect.info,
              version: desk.talksAs() ?? dialect.version.split("v").at(-1),
            },
            agentCapabilities: dialect.capabilities,
          },
        });
      else if (["session/new", "session/load", "session/resume"].includes(method)) {
        tools ??= toolsOf(desk, child);
        const sessionId = params.sessionId ?? `session-${++sessions}`;
        await answer({ result: { sessionId, ...dialect.session(started) } });
      } else if (method === "session/prompt")
        await child.works(async () => {
          prompting = id;
          const prompt = (params.prompt ?? []).map((part: { text?: string }) => part.text ?? "");
          const talk = new AcpTalk(
            prompt.join("\n"),
            wire,
            desk,
            (await tools) ?? { line: null, outlives: false },
            dialect,
            params.sessionId,
            id,
            asks,
          );
          talking = talk;
          await talk.begin();
          await desk.act()(talk);
        });
      else if (method === "session/cancel") {
        if (!talking || talking.over) return;
        talking.over = true;
        await wire.send(rpc({ id: prompting, result: { stopReason: "cancelled" } }), "cancelled");
      } else if (id !== undefined)
        await answer({
          result: method === "session/set_config_option" ? dialect.session(started) : {},
        });
    });
    return child;
  };
