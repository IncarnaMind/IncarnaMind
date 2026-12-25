/** The stand-in program talking as Claude Code 2.1.348 does: stream-json, a check or a conversation. */
import { AGENT_TOOLS } from "../../../src/core/api";
import { ProgramProcess, type Wire, type WireEvents } from "./process";
import { type Desk, type Started, Talk, type Tools, toolsOf, wireFor } from "./talk";
import type { Answer } from "./toolLine";

const SERVER = "incarnamind";
const own = (name: string) => `mcp__${SERVER}__${name}`;
const says = (content: object[], more: object = {}) => ({
  type: "assistant",
  message: { role: "assistant", model: "claude-haiku-5-5", content },
  ...more,
});
const streams = (event: object) => ({ type: "stream_event", event });

const SERVICE = {
  limit: ["rate_limit", 429, "You've hit your limit · resets 9:50pm (Europe/London)"],
  "signed-out": ["authentication_failed", 401, "Not logged in · Please run /login"],
  offline: [null, null, "API Error: Connection error. (ECONNREFUSED)"],
} as const;

const RETRIES = [1, 2, 3].map((attempt) => ({
  type: "system",
  subtype: "api_retry",
  attempt,
  max_retries: 10,
  retry_delay_ms: 500 * 2 ** attempt,
  error_status: null,
  error: "unknown",
}));

const EVENTS: Pick<WireEvents, "service" | "stranger"> = {
  service(what, message) {
    // Recorded on 2.1.348 (#5179): it starts as ever, and only then asks its service.
    const starts =
      "type" in message &&
      (message.type === "control_response" || ("subtype" in message && message.subtype === "init"));
    if (starts && what !== "limit") return null;
    const [error, status, words] = SERVICE[what];
    const told = [
      says([{ type: "text", text: words }], {
        is_api_error_message: true,
        ...(error && { error }),
      }),
      {
        type: "result",
        subtype: "success",
        is_error: true,
        terminal_reason: "api_error",
        api_error_status: status,
        result: words,
      },
    ];
    return what === "offline" ? { says: RETRIES, gaveUp: told } : { says: told };
  },
  stranger: (words) => ({ type: "tide_table", words }),
};

class ClaudeTalk extends Talk {
  private said = "";

  constructor(
    prompt: string,
    wire: Wire,
    desk: Desk,
    tools: Tools,
    private readonly conversation: boolean,
    private readonly message: unknown,
    private readonly asked: Map<string, (allowed: boolean) => void>,
  ) {
    super(prompt, wire, desk, tools);
  }

  async begin(): Promise<void> {
    if (this.conversation)
      await this.send({ type: "user", message: this.message, isReplay: true }, "replay");
    await this.send(
      {
        type: "system",
        subtype: "init",
        model: "claude-haiku-5-5",
        session_id: "session-of-the-test",
        ...(this.conversation && { permissionMode: "default" }),
        tools: [...(this.conversation ? ["Bash", "Read"] : []), ...AGENT_TOOLS.map(own)],
        mcp_servers: [{ name: SERVER, status: "connected" }],
      },
      "init",
    );
  }

  async think(): Promise<void> {
    await this.send(
      says([{ type: "thinking", thinking: "Which paragraph?", signature: "s" }]),
      "thinks",
    );
  }

  async say(text: string): Promise<void> {
    this.said = text;
    await this.send(
      streams({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      "words start",
    );
    await this.send(
      streams({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
      "words",
    );
    await this.send(says([{ type: "text", text }]), "says");
  }

  async ask(command: string): Promise<boolean> {
    const id = `toolu-${this.asked.size}`;
    const input = { command, description: "List the files" };
    await this.send(says([{ type: "tool_use", id, name: "Bash", input }]), "own call");
    const answer = new Promise<boolean>((resolve) => this.asked.set(id, resolve));
    await this.send(
      {
        type: "control_request",
        request_id: id,
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input,
          tool_use_id: id,
          permission_suggestions: [],
        },
      },
      "asks",
    );
    const allowed = await answer;
    await this.send(result(id, allowed ? "report.md" : "No.", !allowed), "own call ends");
    return allowed;
  }

  protected async callStarts(id: string, name: string, args: object): Promise<void> {
    await this.send(
      streams({
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id, name: own(name), input: {} },
      }),
      "call starts",
    );
    const json = JSON.stringify(args);
    const half = Math.floor(json.length / 2);
    for (const part of [json.slice(0, half), json.slice(half)])
      await this.send(
        streams({
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: part },
        }),
        "call input",
      );
    await this.send(streams({ type: "content_block_stop", index: 0 }), "call input ends");
    await this.send(says([{ type: "tool_use", id, name: own(name), input: args }]), "call");
  }

  protected async callEnds(id: string, _name: string, _args: object, got: Answer): Promise<void> {
    await this.send(result(id, got.text, got.refused), "call ends");
  }

  async end(): Promise<void> {
    await this.send(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        terminal_reason: "completed",
        result: this.said,
      },
      "result",
    );
    this.flush();
  }
}

const result = (id: string, text: string, failed: boolean) => ({
  type: "user",
  message: {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: id,
        is_error: failed,
        content: [{ type: "text", text }],
      },
    ],
  },
});

export function startClaude({ args }: Started, desk: Desk): ProgramProcess {
  if (args[0] === "--version")
    return ProgramProcess.printing(`${desk.version() ?? "2.1.348"} (Claude Code)\n`);
  if (args[0] !== "-p") return ProgramProcess.printing("", 0);
  const child = new ProgramProcess();
  const wire = wireFor(desk, child, EVENTS);
  const conversation = args.includes("--permission-prompt-tool");
  const asked = new Map<string, (allowed: boolean) => void>();
  let tools: Promise<Tools> | null = null;
  let talking: ClaudeTalk | null = null;
  child.hears(async (line) => {
    const message = JSON.parse(line);
    if (message.type === "control_response") {
      const { request_id: id, response } = message.response ?? {};
      asked.get(id)?.(response?.behavior === "allow");
      asked.delete(id);
      return;
    }
    if (message.type === "control_request") {
      if (message.request?.subtype === "interrupt" && talking) talking.over = true;
      await wire.send(
        {
          type: "control_response",
          response: {
            subtype: "success",
            request_id: message.request_id,
            response: {
              hooks_applied: true,
              hook_on_failure_supported: true,
              still_queued: [],
              cancelled: [],
              effective: { disableAllHooks: true },
              sources: [{ source: "flagSettings", settings: {} }],
            },
          },
        },
        `answers ${message.request?.subtype}`,
      );
      if (message.request?.subtype === "interrupt")
        await wire.send(
          { type: "result", subtype: "error_during_execution", is_error: true },
          "interrupted",
        );
      return;
    }
    if (message.type !== "user") return;
    await child.works(async () => {
      tools ??= toolsOf(desk, child);
      const prompt = String(message.message?.content ?? "");
      const said = message.message;
      const talk = new ClaudeTalk(prompt, wire, desk, await tools, conversation, said, asked);
      talking = talk;
      await talk.begin();
      await desk.act()(talk);
    });
  });
  return child;
}
