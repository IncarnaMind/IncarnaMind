/** The stand-in program talking as Codex 0.170.0 does: `exec` for a check, the app-server for a conversation. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProgramProcess, type Wire, type WireEvents } from "./process";
import { type Desk, type Started, Talk, type Tools, toolsOf, wireFor } from "./talk";
import type { Answer } from "./toolLine";

const LIMIT = "You've hit your usage limit. Try again at 9:50 PM.";
const SIGNED_OUT = "Unauthorized: invalid_api_key";
const WORDS = { limit: LIMIT, "signed-out": SIGNED_OUT } as const;

/** What 0.170.0 says without a network and signed out, as recorded (#5179). */
const NO_DNS =
  "stream disconnected before completion: failed to lookup address information: nodename nor servname provided, or not known";
const EXEC_TRIES = [
  { type: "error", message: `Reconnecting... 2/5 (${NO_DNS})` },
  {
    type: "item.completed",
    item: {
      id: "item_0",
      type: "error",
      message: `Falling back from WebSockets to HTTPS transport. ${NO_DNS}`,
    },
  },
  ...[1, 2].map(() => ({
    type: "error",
    message: "Reconnecting... waiting for network (Connection failed: error sending request)",
  })),
];
const REFUSED =
  "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header";
const tries = (turn: Turn, message: string, status: number | null, additionalDetails: string) => ({
  method: "error",
  params: {
    error: {
      message,
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: status } },
      additionalDetails,
      misalignment: null,
    },
    willRetry: true,
    ...turn,
  },
});
const WAITS = [
  "Reconnecting... waiting for network",
  null,
  "Connection failed: error sending request",
] as const;
const offline = (turn: Turn) => [
  tries(turn, "Reconnecting... 2/5", null, NO_DNS),
  tries(turn, ...WAITS),
  tries(turn, ...WAITS),
];
function signedOut(turn: Turn): object[] {
  const error = {
    message: REFUSED,
    codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
    additionalDetails: null,
    misalignment: null,
  };
  return [
    ...[2, 3, 4, 5].map((n) => tries(turn, `Reconnecting... ${n}/5`, 401, REFUSED)),
    { method: "error", params: { error, willRetry: false, ...turn } },
    turnEnds(turn, "failed", error),
  ];
}

const CATALOG = {
  models: [
    {
      slug: "gpt-6.2-sol",
      priority: 1,
      visibility: "list",
      supported_in_api: true,
      tool_mode: "code_mode_only",
      apply_patch_tool_type: "freeform",
      multi_agent_version: "v2",
      experimental_supported_tools: ["clock"],
      supports_search_tool: true,
    },
  ],
};

/** The value of `-c <key>=…`, or undefined where it wasn't given. */
function setting(args: readonly string[], key: string): unknown {
  const said = args.findLast((arg, at) => args[at - 1] === "-c" && arg.startsWith(`${key}=`));
  if (said === undefined) return undefined;
  const value = said.slice(key.length + 1);
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** What Codex would send its model before the first word: the check's Tools, and its rules. */
function promptInput({ args, cwd }: Started): object[] {
  const file = join(cwd, ".codex", "config.toml");
  const inFolder = existsSync(file)
    ? /^developer_instructions = (.*)$/m.exec(readFileSync(file, "utf8"))?.[1]
    : undefined;
  const rules = setting(args, "developer_instructions") ?? (inFolder ? JSON.parse(inFolder) : "");
  const tools = setting(args, "mcp_servers.incarnamind.enabled_tools");
  const named = (names: unknown) =>
    (Array.isArray(names) ? names : []).map((name) => ({ name: String(name) }));
  return [
    {
      type: "additional_tools",
      role: "developer",
      tools: [
        {
          type: "namespace",
          name: "functions",
          tools: named(["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]),
        },
        { type: "namespace", name: "mcp__incarnamind", tools: named(tools) },
      ],
    },
    { type: "message", role: "developer", content: [{ type: "input_text", text: rules }] },
    { type: "message", role: "user", content: [] },
  ];
}

const EXEC_EVENTS: Pick<WireEvents, "service" | "stranger"> = {
  service(what, message) {
    if (what === "offline") {
      const starts = "type" in message && /^(thread|turn)\.started$/.test(String(message.type));
      return starts ? null : { says: EXEC_TRIES, triesOn: true };
    }
    const error = { message: WORDS[what] };
    return {
      says: [
        { type: "error", ...error },
        { type: "turn.failed", error },
      ],
    };
  },
  stranger: (words) => ({ type: "rate_limits.updated", words }),
};

/** One `codex exec --json`: a check. */
class ExecTalk extends Talk {
  private item = 0;

  async begin(): Promise<void> {
    await this.send({ type: "thread.started", thread_id: "thread-of-the-test" }, "thread");
    await this.send({ type: "turn.started" }, "turn");
  }

  private completed(item: object, label: string): Promise<void> {
    return this.send({ type: "item.completed", item: { id: this.nextId(), ...item } }, label);
  }

  private nextId = () => `item_${this.item++}`;

  think(): Promise<void> {
    return this.completed({ type: "reasoning", text: "Which paragraph?" }, "thinks");
  }

  say(text: string): Promise<void> {
    return this.completed({ type: "agent_message", text }, "says");
  }

  /** A check's Codex has no command to ask about. */
  ask = async () => false;

  private shown = (id: string, tool: string, args: object) => ({
    id,
    type: "mcp_tool_call",
    server: "incarnamind",
    tool,
    arguments: args,
  });

  protected callStarts(id: string, name: string, args: object): Promise<void> {
    const item = { ...this.shown(id, name, args), status: "in_progress" };
    return this.send({ type: "item.started", item }, "call");
  }

  protected callEnds(id: string, name: string, args: object, got: Answer): Promise<void> {
    const status = got.refused ? "failed" : "completed";
    return this.send(
      { type: "item.completed", item: { ...this.shown(id, name, args), status } },
      "call ends",
    );
  }

  async end(): Promise<void> {
    await this.send(
      { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } },
      "result",
    );
    this.flush();
  }
}

const AT_LIMIT = { message: LIMIT, codexErrorInfo: "usageLimitExceeded" };

/** The ids of the turn under way on one app-server. */
interface Turn {
  threadId: string;
  turnId: string;
}

/** One turn of an app-server's thread: a request in a Note. */
class ServerTalk extends Talk {
  constructor(
    prompt: string,
    wire: Wire,
    desk: Desk,
    tools: Tools,
    private readonly turn: Turn,
    private readonly message: string | null,
    private readonly asks: (
      method: string,
      params: object,
    ) => { ask: object; answer: Promise<Said> },
  ) {
    super(prompt, wire, desk, tools);
  }

  private item(how: "started" | "completed", item: object, label: string): Promise<void> {
    return this.send({ method: `item/${how}`, params: { item, ...this.turn } }, label);
  }

  async begin(): Promise<void> {
    const { threadId, turnId } = this.turn;
    await this.send(
      { method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } },
      "turn",
    );
    await this.item(
      "started",
      {
        type: "userMessage",
        id: "user-1",
        clientId: this.message,
        content: [{ type: "text", text: this.prompt }],
      },
      "replay",
    );
  }

  async think(): Promise<void> {
    const item = { type: "reasoning", id: "thought-1", summary: [], content: [] };
    await this.item("started", item, "thinks");
    await this.item("completed", { ...item, content: ["Which paragraph?"] }, "thought ends");
  }

  async say(text: string): Promise<void> {
    const item = { type: "agentMessage", id: "msg-1", phase: "final_answer" };
    await this.item("started", { ...item, text: "" }, "words start");
    await this.send(
      { method: "item/agentMessage/delta", params: { ...this.turn, itemId: "msg-1", delta: text } },
      "words",
    );
    await this.item("completed", { ...item, text }, "says");
  }

  async ask(command: string): Promise<boolean> {
    const item = {
      type: "commandExecution",
      id: "exec-1",
      command: `/bin/zsh -lc '${command}'`,
      cwd: "",
      status: "inProgress",
      commandActions: [{ type: "unknown", command }],
    };
    await this.item("started", item, "own call");
    const { ask, answer } = this.asks("item/commandExecution/requestApproval", {
      kind: "command",
      ...this.turn,
      itemId: item.id,
      reason: "May I list the files?",
      command: item.command,
      cwd: item.cwd,
      availableDecisions: ["accept", "cancel"],
    });
    await this.send(ask, "asks");
    const allowed = (await answer).decision === "accept";
    await this.item(
      "completed",
      { ...item, status: allowed ? "completed" : "declined", exitCode: allowed ? 0 : null },
      "own call ends",
    );
    return allowed;
  }

  private shown = (id: string, tool: string, args: object) => ({
    type: "mcpToolCall",
    id,
    server: "incarnamind_note",
    tool,
    arguments: args,
  });

  protected callStarts(id: string, name: string, args: object): Promise<void> {
    return this.item("started", { ...this.shown(id, name, args), status: "inProgress" }, "call");
  }

  protected callEnds(id: string, name: string, args: object, got: Answer): Promise<void> {
    const status = got.refused ? "failed" : "completed";
    return this.item("completed", { ...this.shown(id, name, args), status }, "call ends");
  }

  async end(): Promise<void> {
    await this.send(turnEnds(this.turn, "completed", null), "result");
    this.flush();
  }
}

type Said = { decision?: string };

const turnEnds = ({ threadId, turnId }: Turn, status: string, error: object | null) => ({
  method: "turn/completed",
  params: { threadId, turn: { id: turnId, status, error, items: [] } },
});

function startAppServer(desk: Desk): ProgramProcess {
  const child = new ProgramProcess();
  let turn: Turn = { threadId: "thread-1", turnId: "turn-0" };
  let turns = 0;
  let talking: ServerTalk | null = null;
  let tools: Promise<Tools> | null = null;
  const asked = new Map<unknown, (answer: Said) => void>();
  const wire = wireFor(desk, child, {
    service(what, message) {
      if ("id" in message && !("method" in message))
        return what === "limit"
          ? { says: [{ id: message.id, error: { code: -32603, message: LIMIT } }] }
          : null;
      if (what === "offline") return { says: offline(turn), triesOn: true };
      if (talking) talking.over = true;
      return {
        says: what === "signed-out" ? signedOut(turn) : [turnEnds(turn, "failed", AT_LIMIT)],
      };
    },
    stranger: (words) => ({ method: "tides/changed", params: { words } }),
  });
  const asks = (method: string, params: object) => {
    const id = `ask-${asked.size}`;
    const answer = new Promise<Said>((resolve) => asked.set(id, resolve));
    return { ask: { id, method, params }, answer };
  };
  const answers: Record<string, (params: Record<string, unknown>) => object> = {
    initialize: () => ({ userAgent: `codex/${desk.talksAs() ?? "0.170.0"}`, codexHome: "" }),
    "config/read": () => ({
      config: { model: null, model_provider: null, model_providers: {} },
    }),
    "model/list": () => ({
      data: [
        {
          id: "gpt-6.2-sol",
          model: "gpt-6.2-sol",
          displayName: "GPT-6.2 Sol",
          description: "",
          hidden: false,
          isDefault: true,
        },
      ],
      nextCursor: null,
    }),
    "thread/start": () => thread(turn.threadId),
    "thread/resume": (params) => thread(String(params.threadId)),
    "thread/read": (params) => ({ thread: { id: params.threadId, cwd: "" } }),
    "thread/memoryMode/set": () => ({}),
    "thread/delete": () => ({}),
    "turn/interrupt": () => ({}),
  };
  child.hears(async (line) => {
    const { id, method, params = {}, result = {} } = JSON.parse(line);
    if (method === undefined) {
      asked.get(id)?.(result);
      asked.delete(id);
      return;
    }
    if (id === undefined) return;
    if (method === "turn/start") {
      await child.works(async () => {
        tools ??= toolsOf(desk, child);
        turn = { threadId: String(params.threadId), turnId: `turn-${++turns}` };
        await wire.send(
          { id, result: { turn: { id: turn.turnId, status: "inProgress", items: [] } } },
          "answers turn/start",
        );
        const prompt = String(params.input?.[0]?.text ?? "");
        const said = params.clientUserMessageId ?? null;
        const talk = new ServerTalk(prompt, wire, desk, await tools, turn, said, asks);
        talking = talk;
        await talk.begin();
        await desk.act()(talk);
      });
      return;
    }
    const answer = answers[method];
    if (method === "turn/interrupt" && talking) talking.over = true;
    await wire.send(
      answer
        ? { id, result: answer(params) }
        : { id, error: { code: -32601, message: "Method not found" } },
      `answers ${method}`,
    );
    if (method === "turn/interrupt")
      await wire.send(turnEnds(turn, "interrupted", null), "interrupted");
  });
  return child;
}

const thread = (id: string) => ({
  thread: { id },
  model: "gpt-6.2-sol",
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  sandbox: { type: "readOnly", networkAccess: false },
  instructionSources: [],
});

export function startCodex(started: Started, desk: Desk): ProgramProcess {
  const { args } = started;
  if (args[0] === "--version")
    return ProgramProcess.printing(`codex-cli ${desk.version() ?? "0.170.0"}\n`);
  if (args[0] === "app-server") return startAppServer(desk);
  if (args[0] === "debug")
    return ProgramProcess.printing(
      `${JSON.stringify(args[1] === "models" ? CATALOG : promptInput(started))}\n`,
    );
  if (args[0] !== "exec") return ProgramProcess.printing("", 0);
  const child = new ProgramProcess();
  const wire = wireFor(desk, child, EXEC_EVENTS);
  void child.works(async () => {
    let prompt = "";
    for await (const chunk of child.stdin) prompt += chunk;
    const talk = new ExecTalk(prompt, wire, desk, await toolsOf(desk, child));
    await talk.begin();
    await desk.act()(talk);
    child.exit(0);
  });
  return child;
}
