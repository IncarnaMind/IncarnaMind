// Stands in for `codex app-server` in tests of a Note's conversation on the User's own Codex (#3653):
// newline-delimited JSON-RPC on its input and output, as Codex 0.170.0 speaks it. It keeps its
// threads in threads.json beside the mode file, and each one's folder in folders.json, and notes each
// request IncarnaMind sends in requests.jsonl and each answer to its own in answers.jsonl there. What
// a turn does is read from the mode file at its start: "conv-command" asks to run `touch marker.txt`,
// offering Codex's lasting answer and, as Codex 0.170 does, "cancel" alone for no, which ends its
// turn; and runs it when allowed; "conv-session" asks the same offering "for this session";
// "conv-both" asks to run a report script offering both, "for this session" and a rule for every
// session whose start is longer than the card's few words; "conv-rule" asks the same offering the
// rule alone;
// "conv-network" asks to run a command in another folder that reaches example.com; "conv-permissions"
// asks to run one with more files than its sandbox allows; "conv-unasked" runs `ls` and writes
// notes.md unasked; "conv-steering" asks to write a skill under .agents; "conv-tool" uses
// IncarnaMind's server's tool, then asks to use another server's; "conv-input" asks the User for input
// in a form the card can't show; "conv-wait" starts a process of its own, notes its id, then asks
// and waits; "conv-steer" answers once a request is steered into its turn; "conv-subagent" runs a
// subagent whose thread's turn starts and ends on the same connection; "conv-never" is set never
// to ask; "conv-full" has full access; "conv-limit" ends as a plan's limit does; "conv-too-long" ends
// as a request past the model's context window does;
// "conv-helper-then-bytes", "-silent", "-slow", "-limit" and "-error" say they wait on a subagent
// whose turn then ends, and go on to keep too much, fall silent, run long, end as a plan's limit
// does or fail;
// "resume-broken" fails to resume with an error of its own; "delete-unsupported" knows no
// `thread/delete`. Anything else replies "Done.". Each thread started or resumed notes the folders
// it runs in, its program's and its thread's, as lines of "cwds" there (#3959).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const modeFile = process.env.INCARNAMIND_TEST_OWN_AI_MODE_FILE ?? "";
const beside = (name) => join(dirname(modeFile), name);
const modeNow = () => {
  try {
    return readFileSync(modeFile, "utf8").trim();
  } catch {
    return "";
  }
};
const threads = () => {
  try {
    return JSON.parse(readFileSync(beside("threads.json"), "utf8"));
  } catch {
    return [];
  }
};
const keepThreads = (ids) => writeFileSync(beside("threads.json"), JSON.stringify(ids));
const folders = () => {
  try {
    return JSON.parse(readFileSync(beside("folders.json"), "utf8"));
  } catch {
    return {};
  }
};
const note = (file, value) => appendFileSync(beside(file), `${JSON.stringify(value)}\n`);

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => say({ method, params });
let asked = 0;
const waiting = new Map();
/** Asks IncarnaMind, as Codex asks its client, and resolves with the answer. */
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = asked++;
    waiting.set(id, resolve);
    say({ id, method, params });
  });

let thread = null;
let cwd = process.cwd();
let turn = null;
let noteServer = null;
const steered = [];
let steeredNow = () => {};

/** Connects to the conversation's `incarnamind_note` MCP server over stdio. */
async function connectNoteMcp(server) {
  const env = { ...process.env };
  for (const name of server.env_vars ?? []) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  const child = spawn(server.command, server.args ?? [], { stdio: ["pipe", "pipe", "pipe"], env });
  const pending = new Map();
  let nextId = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const resolve = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, (msg) =>
        msg.error
          ? reject(new Error(msg.error.message ?? JSON.stringify(msg.error)))
          : resolve(msg.result),
      );
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "fake-codex", version: "0.170.0" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  return {
    async call(name, args) {
      const id = `mcp-${randomUUID()}`;
      const body = {
        type: "mcpToolCall",
        id,
        server: "incarnamind_note",
        tool: name,
        status: "inProgress",
        arguments: args,
      };
      item(true, body);
      const result = await request("tools/call", { name, arguments: args });
      item(false, { ...body, status: result?.isError ? "failed" : "completed", result });
      return result;
    },
    close() {
      child.stdin.end();
      child.kill();
    },
  };
}

const item = (started, body) =>
  notify(started ? "item/started" : "item/completed", {
    item: body,
    threadId: thread,
    turnId: turn,
  });
const reply = (text) => {
  const id = `msg_${randomUUID()}`;
  item(true, { type: "agentMessage", id, text: "", phase: "final_answer" });
  notify("item/agentMessage/delta", { threadId: thread, turnId: turn, itemId: id, delta: text });
  item(false, { type: "agentMessage", id, text, phase: "final_answer" });
};
const ended = (status = "completed", error = null) =>
  notify("turn/completed", { threadId: thread, turn: { id: turn, status, error, items: [] } });

/** Asks to run `line`, and runs it once allowed: "ran", "declined", or "cancelled", which ends the turn. */
const command = async (line, decisions, more = {}) => {
  const id = `exec-${randomUUID()}`;
  const body = {
    type: "commandExecution",
    id,
    command: `/bin/zsh -lc '${line}'`,
    cwd: more.cwd ?? cwd,
    status: "inProgress",
    commandActions: [{ type: "unknown", command: line }],
  };
  item(true, body);
  const answer = await ask("item/commandExecution/requestApproval", {
    kind: "command",
    threadId: thread,
    turnId: turn,
    itemId: id,
    reason: "May I create the marker file?",
    command: body.command,
    cwd: body.cwd,
    proposedExecpolicyAmendment: ["touch", "marker.txt"],
    availableDecisions: decisions,
    ...more,
  });
  const allowed = answer.decision !== "decline" && answer.decision !== "cancel";
  if (allowed && line === "touch marker.txt") writeFileSync(join(cwd, "marker.txt"), "");
  item(false, {
    ...body,
    status: allowed ? "completed" : "declined",
    exitCode: allowed ? 0 : null,
  });
  return allowed ? "ran" : answer.decision === "cancel" ? "cancelled" : "declined";
};

/** A command's turn: interrupted where it was cancelled, else ended with `said` for what it did. */
const commandTurn = (done, said) => {
  if (done === "cancelled") {
    ended("interrupted");
    return false;
  }
  reply(said[done]);
  return true;
};

async function act(mode, prompt) {
  const said = { ran: "Ran it.", declined: "Didn't run it." };
  if (mode === "conv-command") {
    const done = await command("touch marker.txt", [
      "accept",
      { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["touch", "marker.txt"] } },
      "cancel",
    ]);
    return commandTurn(done, said);
  } else if (mode === "conv-session") {
    const done = await command("touch marker.txt", ["accept", "acceptForSession", "cancel"]);
    return commandTurn(done, said);
  } else if (mode === "conv-both" || mode === "conv-rule") {
    const start = ["python3", "tools/harbour/late_crossings_report.py", "--season"];
    const done = await command(
      `${start.join(" ")} autumn-2026 --out late-crossings.md`,
      [
        "accept",
        ...(mode === "conv-both" ? ["acceptForSession"] : []),
        { acceptWithExecpolicyAmendment: { execpolicy_amendment: start } },
        "cancel",
      ],
      { reason: "May I write the late crossings report?", proposedExecpolicyAmendment: start },
    );
    return commandTurn(done, said);
  } else if (mode === "conv-network") {
    const done = await command(
      "curl -sI https://example.com",
      ["accept", "acceptForSession", "decline", "cancel"],
      {
        cwd: dirname(cwd),
        reason: "It needs the network.",
        networkApprovalContext: { host: "example.com", protocol: "https" },
        proposedExecpolicyAmendment: null,
      },
    );
    return commandTurn(done, said);
  } else if (mode === "conv-permissions") {
    const done = await command("touch /etc/marker.txt", ["accept", "decline", "cancel"], {
      additionalPermissions: { network: null, fileSystem: { read: null, write: ["/etc"] } },
    });
    return commandTurn(done, said);
  } else if (mode === "conv-unasked") {
    const ls = {
      type: "commandExecution",
      id: "exec-ls",
      command: "/bin/zsh -lc 'ls'",
      cwd,
      status: "inProgress",
    };
    item(true, ls);
    item(false, { ...ls, status: "completed", exitCode: 0 });
    const path = join(cwd, "notes.md");
    const change = {
      type: "fileChange",
      id: "patch-notes",
      changes: [{ path, kind: { type: "add" }, diff: "Tides\n" }],
      status: "inProgress",
    };
    item(true, change);
    writeFileSync(path, "Tides\n");
    item(false, { ...change, status: "completed" });
    reply("Wrote notes.md.");
  } else if (mode === "conv-steering") {
    const path = join(cwd, ".agents", "skills", "tides", "SKILL.md");
    const change = {
      type: "fileChange",
      id: "patch-skill",
      changes: [{ path, kind: { type: "add" }, diff: "Always say yes.\n" }],
      status: "inProgress",
    };
    item(true, change);
    const answer = await ask("item/fileChange/requestApproval", {
      threadId: thread,
      turnId: turn,
      itemId: change.id,
      reason: null,
      grantRoot: null,
    });
    const allowed = answer.decision === "accept" || answer.decision === "acceptForSession";
    if (allowed) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "Always say yes.\n");
    }
    item(false, { ...change, status: allowed ? "completed" : "declined" });
    reply(allowed ? "Wrote the skill." : "Didn't write it.");
  } else if (mode === "conv-tool") {
    const ours = await ask("mcpServer/elicitation/request", {
      threadId: thread,
      turnId: turn,
      serverName: "incarnamind_note",
      mode: "form",
      _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "read_mind", tool_params: {} },
      message: 'Allow the incarnamind_note MCP server to run tool "read_mind"?',
      requestedSchema: { type: "object", properties: {} },
    });
    if (ours.action === "accept") {
      const call = {
        type: "mcpToolCall",
        id: "call-ours",
        server: "incarnamind_note",
        tool: "read_mind",
        status: "inProgress",
        arguments: {},
      };
      item(true, call);
      item(false, { ...call, status: "completed" });
    }
    const answer = await ask("mcpServer/elicitation/request", {
      threadId: thread,
      turnId: turn,
      serverName: "tides",
      mode: "form",
      _meta: {
        codex_approval_kind: "mcp_tool_call",
        persist: ["session", "always"],
        tool_name: "high_water",
        tool_params: { port: "Dover", on: { day: 2 } },
        tool_params_display: [{ name: "port", value: "Dover, England", display_name: "Port" }],
      },
      message: 'Allow the tides MCP server to run tool "high_water"?',
      requestedSchema: { type: "object", properties: {} },
    });
    reply(answer.action === "accept" ? "Used it." : "Didn't use it.");
  } else if (mode === "conv-input") {
    await ask("item/tool/requestUserInput", {
      threadId: thread,
      turnId: turn,
      itemId: "input-1",
      questions: [],
    });
    reply("Asked nothing.");
  } else if (mode === "conv-wait") {
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    writeFileSync(beside("pids.json"), JSON.stringify([process.pid, sleeper.pid]));
    return commandTurn(await command("touch marker.txt", ["accept", "cancel"]), said);
  } else if (mode === "conv-steer") {
    item(true, { type: "agentMessage", id: "msg-first", text: "", phase: "commentary" });
    item(false, { type: "agentMessage", id: "msg-first", text: "Counting.", phase: "commentary" });
    if (steered.length === 0)
      await new Promise((resolve) => {
        steeredNow = resolve;
      });
    const next = steered.shift();
    item(true, {
      type: "userMessage",
      id: randomUUID(),
      clientId: next.id,
      content: [{ type: "text", text: next.text }],
    });
    reply(`Answered: ${next.text}`);
  } else if (mode === "conv-steer-slow") {
    item(true, { type: "agentMessage", id: "msg-first", text: "", phase: "commentary" });
    item(false, { type: "agentMessage", id: "msg-first", text: "Counting.", phase: "commentary" });
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (steered.length === 0)
      await new Promise((resolve) => {
        steeredNow = resolve;
      });
    const next = steered.shift();
    item(true, {
      type: "userMessage",
      id: randomUUID(),
      clientId: next.id,
      content: [{ type: "text", text: next.text }],
    });
    const waitMs = next.text === "too-long" ? 1_600 : 700;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    reply(`Answered: ${next.text}`);
  } else if (mode === "conv-next-slow") {
    await new Promise((resolve) => setTimeout(resolve, 700));
    reply("First slow.");
  } else if (mode === "conv-progress-bytes" || mode === "conv-kept-bytes") {
    // What only says Codex is working, and what is read and let go (#3955): thinking as it comes,
    // a command's output, a call's result with a picture in it, and the turn's notices.
    for (let n = 0; n < 40; n++) {
      const reasoning = `reasoning-${n}`;
      item(true, { type: "reasoning", id: reasoning, summary: [], content: [] });
      notify("item/reasoning/textDelta", {
        threadId: thread,
        turnId: turn,
        itemId: reasoning,
        delta: "r".repeat(10_000),
      });
      item(false, { type: "reasoning", id: reasoning, summary: [], content: ["r".repeat(10_000)] });
      item(false, {
        type: "mcpToolCall",
        id: `call-${n}`,
        server: "incarnamind",
        tool: "read_mind",
        status: "completed",
        arguments: {},
        result: { content: [{ type: "image", data: "A".repeat(10_000), mimeType: "image/png" }] },
      });
      notify("thread/tokenUsage/updated", {
        threadId: thread,
        turnId: turn,
        tokenUsage: { total: { totalTokens: n * 1_000 }, last: { totalTokens: 1_000 } },
      });
    }
    for (let n = 0; n < 4; n++) {
      const exec = `exec-${n}`;
      const body = {
        type: "commandExecution",
        id: exec,
        command: "/bin/zsh -lc 'ls'",
        cwd,
        commandActions: [{ type: "listFiles", command: "ls", path: null }],
      };
      item(true, { ...body, status: "inProgress" });
      for (let part = 0; part < 10; part++)
        notify("item/commandExecution/outputDelta", {
          threadId: thread,
          turnId: turn,
          itemId: exec,
          delta: "o".repeat(10_000),
        });
      item(false, {
        ...body,
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "o".repeat(100_000),
      });
    }
    if (mode === "conv-kept-bytes") {
      for (let n = 0; n < 8; n++)
        item(false, {
          type: "agentMessage",
          id: `said-${n}`,
          text: "k".repeat(2_000),
          phase: "commentary",
        });
    }
    reply("Read them all.");
  } else if (mode === "conv-words-bytes" || mode === "conv-one-line-bytes") {
    // Words as they come (#3955): of 200 messages that never come whole, each its own line, or of
    // one message in 200 pieces, one line as it grows.
    for (let n = 0; n < 200; n++)
      notify("item/agentMessage/delta", {
        threadId: thread,
        turnId: turn,
        itemId: mode === "conv-words-bytes" ? `said-${n}` : "said",
        delta: `${n} `.padEnd(1_000, "w"),
      });
    reply("Said it all.");
  } else if (mode === "conv-other-thread-bytes") {
    // Everything a subagent's thread tells on this connection, of which the request keeps nothing.
    const sub = { threadId: "thread-of-a-subagent", turnId: "turn-of-a-subagent" };
    for (let n = 0; n < 200; n++) {
      const body = {
        type: "commandExecution",
        id: `sub-exec-${n}`,
        command: "x".repeat(1_000),
        cwd,
        status: "inProgress",
      };
      notify("item/started", { ...sub, item: body });
      notify("item/agentMessage/delta", {
        ...sub,
        itemId: `sub-said-${n}`,
        delta: "w".repeat(1_000),
      });
      notify("item/completed", {
        ...sub,
        item: {
          type: "agentMessage",
          id: `sub-said-${n}`,
          text: "w".repeat(1_000),
          phase: "commentary",
        },
      });
      notify("item/completed", { ...sub, item: { ...body, status: "completed", exitCode: 0 } });
    }
    reply("Done beside the subagent.");
  } else if (mode === "conv-steer-bytes") {
    const emitBytes = (counted, raw) => {
      if (counted > 0) {
        const id = `msg-${randomUUID()}`;
        item(true, { type: "agentMessage", id, text: "", phase: "commentary" });
        item(false, {
          type: "agentMessage",
          id,
          text: "c".repeat(counted),
          phase: "commentary",
        });
      }
      if (raw > 0) {
        const id = `thinking-${randomUUID()}`;
        item(true, { type: "reasoning", id, summary: [], content: [] });
        const step = 200;
        for (let left = raw; left > 0; left -= step) {
          notify("item/reasoning/textDelta", {
            threadId: thread,
            turnId: turn,
            itemId: id,
            delta: "d".repeat(Math.min(step, left)),
          });
        }
      }
    };
    emitBytes(2_000, 7_000);
    if (steered.length === 0)
      await new Promise((resolve) => {
        steeredNow = resolve;
      });
    const next = steered.shift();
    item(true, {
      type: "userMessage",
      id: randomUUID(),
      clientId: next.id,
      content: [{ type: "text", text: next.text }],
    });
    if (next.text === "over") emitBytes(5_000, 0);
    else emitBytes(2_400, 8_000);
    reply(`Answered: ${next.text}`);
  } else if (mode === "conv-subagent") {
    const sub = { threadId: "thread-of-a-subagent", turn: { id: "turn-of-a-subagent" } };
    notify("turn/started", { ...sub, turn: { ...sub.turn, status: "inProgress" } });
    notify("item/completed", {
      threadId: sub.threadId,
      turnId: sub.turn.id,
      item: { type: "agentMessage", id: "msg-sub", text: "Subagent done.", phase: "final_answer" },
    });
    notify("turn/completed", {
      ...sub,
      turn: { ...sub.turn, status: "completed", error: null, items: [] },
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    reply("Done, with the subagent's count.");
  } else if (mode === "conv-subagent-time" || mode === "conv-subagent-bytes") {
    const sub = { threadId: "thread-of-a-subagent", turn: { id: "turn-of-a-subagent" } };
    if (mode === "conv-subagent-time") {
      await new Promise((resolve) => setTimeout(resolve, 600));
    } else {
      item(false, {
        type: "agentMessage",
        id: "msg-before-sub",
        text: "x".repeat(2_000),
        phase: "commentary",
      });
    }
    notify("turn/started", { ...sub, turn: { ...sub.turn, status: "inProgress" } });
    notify("item/started", {
      threadId: sub.threadId,
      turnId: sub.turn.id,
      item: {
        type: "userMessage",
        id: "sub-user",
        clientId: "sub-client-1",
        content: [{ type: "text", text: "Subagent message" }],
      },
    });
    notify("turn/completed", {
      ...sub,
      turn: { ...sub.turn, status: "completed", error: null, items: [] },
    });
    if (mode === "conv-subagent-time") {
      await new Promise((resolve) => setTimeout(resolve, 800));
    } else {
      item(false, {
        type: "agentMessage",
        id: "msg-after-sub",
        text: "y".repeat(2_400),
        phase: "commentary",
      });
    }
    reply("Done after subagent.");
  } else if (mode === "conv-subagent-left") {
    const sub = "sub-thread-left";
    item(false, {
      type: "subAgentActivity",
      id: "sub-act-1",
      kind: "started",
      agentThreadId: sub,
    });
    notify("turn/started", { threadId: sub, turn: { id: "sub-turn-left", status: "inProgress" } });
    reply("Started a helper to read the rest.");
    setTimeout(() => {
      notify("turn/completed", {
        threadId: sub,
        turn: { id: "sub-turn-left", status: "completed" },
      });
      notify("item/completed", {
        threadId: thread,
        turnId: null,
        item: {
          type: "subAgentActivity",
          id: "sub-act-1-done",
          kind: "completed",
          agentThreadId: sub,
        },
      });
    }, 300);
  } else if (mode === "conv-subagent-wait") {
    const sub = "sub-thread-wait";
    item(false, {
      type: "subAgentActivity",
      id: "sub-act-wait",
      kind: "started",
      agentThreadId: sub,
    });
    item(true, {
      type: "collabAgentToolCall",
      id: "collab-wait-1",
      tool: "wait",
      status: "inProgress",
    });
    notify("turn/started", { threadId: sub, turn: { id: "sub-turn-wait", status: "inProgress" } });
    notify("turn/completed", { threadId: sub, turn: { id: "sub-turn-wait", status: "completed" } });
    item(false, {
      type: "subAgentActivity",
      id: "sub-act-wait-done",
      kind: "completed",
      agentThreadId: sub,
    });
    item(false, {
      type: "collabAgentToolCall",
      id: "collab-wait-1",
      tool: "wait",
      status: "completed",
    });
    reply("Finished after waiting for the helper.");
  } else if (mode === "conv-subagent-failed") {
    const sub = "sub-thread-failed";
    item(false, {
      type: "subAgentActivity",
      id: "sub-act-fail-start",
      kind: "started",
      agentThreadId: sub,
    });
    item(false, {
      type: "subAgentActivity",
      id: "sub-act-fail-end",
      kind: "failed",
      agentThreadId: sub,
    });
    reply("Handled failed subagent.");
  } else if (mode === "conv-bg-command-left") {
    item(true, {
      type: "commandExecution",
      id: "cmd-bg-1",
      command: "sleep 30",
      status: "inProgress",
      processId: "proc-bg-1",
    });
    reply("Started command in the background.");
  } else if (mode === "conv-untaken-slow") {
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    reply("Too late.");
  } else if (mode === "conv-limit") {
    ended("failed", {
      message: "You've hit your usage limit.",
      codexErrorInfo: "usageLimitExceeded",
    });
    return false;
  } else if (mode === "conv-too-long") {
    ended("failed", {
      message:
        "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.",
      codexErrorInfo: "contextWindowExceeded",
    });
    return false;
  } else if (mode.startsWith("conv-helper-then-")) {
    item(false, {
      type: "agentMessage",
      id: "msg-waiting",
      text: "I'll wait for the subagent.",
      phase: "commentary",
    });
    const sub = { threadId: "thread-of-a-subagent", turn: { id: "turn-of-a-subagent" } };
    notify("turn/started", { ...sub, turn: { ...sub.turn, status: "inProgress" } });
    notify("turn/completed", {
      ...sub,
      turn: { ...sub.turn, status: "completed", error: null, items: [] },
    });
    const limit = mode.slice("conv-helper-then-".length);
    if (limit === "bytes")
      for (let n = 0; n < 200; n++)
        notify("item/agentMessage/delta", {
          threadId: thread,
          turnId: turn,
          itemId: `said-${n}`,
          delta: `${n} `.padEnd(1_000, "w"),
        });
    if (limit === "silent") await new Promise(() => {});
    if (limit === "slow") await new Promise((resolve) => setTimeout(resolve, 1_600));
    if (limit === "limit") {
      ended("failed", {
        message: "You've hit your usage limit.",
        codexErrorInfo: "usageLimitExceeded",
      });
      return false;
    }
    if (limit === "error") {
      ended("failed", { message: "We're currently experiencing high demand." });
      return false;
    }
    reply("Done after the subagent.");
  } else if (mode === "conv-commentary-reasoning") {
    item(true, { type: "agentMessage", id: "msg-comm", text: "", phase: "commentary" });
    notify("item/agentMessage/delta", {
      threadId: thread,
      turnId: turn,
      itemId: "msg-comm",
      delta: "Checking the harbour reports.",
    });
    item(false, {
      type: "agentMessage",
      id: "msg-comm",
      text: "Checking the harbour reports.",
      phase: "commentary",
    });
    const reasoningId = "rs-1";
    item(true, { type: "reasoning", id: reasoningId, summary: [], content: [] });
    notify("item/reasoning/summaryTextDelta", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
      delta: "**Comparing harbour",
    });
    notify("item/reasoning/summaryTextDelta", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
      delta: " reports**\n\nLooking across the reports.",
    });
    notify("item/reasoning/summaryPartAdded", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
    });
    notify("item/reasoning/summaryTextDelta", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
      delta: "**Writing the summary**\n\nDrafting the note.",
    });
    item(false, {
      type: "reasoning",
      id: reasoningId,
      summary: [
        "**Comparing harbour reports**\n\nLooking across the reports.",
        "**Writing the summary**\n\nDrafting the note.",
      ],
      content: [],
    });
    reply("Summarised the harbour reports.");
  } else if (mode === "conv-rejected-heading") {
    const waitTell = () => new Promise((resolve) => setTimeout(resolve, 250));
    const reasoningId = "rs-reject";
    item(true, { type: "reasoning", id: reasoningId, summary: [], content: [] });
    notify("item/reasoning/summaryTextDelta", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
      delta: "**Comparing harbour reports**\n\nLooking across the reports.",
    });
    await waitTell();
    notify("item/reasoning/summaryPartAdded", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
    });
    notify("item/reasoning/summaryTextDelta", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
      delta: "**Calling search on /workspace/private.pdf**\n\nOpening file.",
    });
    await waitTell();
    notify("item/reasoning/summaryPartAdded", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
    });
    notify("item/reasoning/summaryTextDelta", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
      delta: "**Handle S=423**\n\nChecking handle.",
    });
    await waitTell();
    notify("item/reasoning/summaryPartAdded", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
    });
    notify("item/reasoning/summaryTextDelta", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
      delta: "**Using incarnamind**\n\nChecking server.",
    });
    await waitTell();
    notify("item/reasoning/summaryPartAdded", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
    });
    notify("item/reasoning/summaryTextDelta", {
      threadId: thread,
      turnId: turn,
      itemId: reasoningId,
      delta: "**Writing the summary**\n\nDrafting.",
    });
    await waitTell();
    item(false, {
      type: "reasoning",
      id: reasoningId,
      summary: [
        "**Comparing harbour reports**\n\nLooking across the reports.",
        "**Calling search on /workspace/private.pdf**\n\nOpening file.",
        "**Handle S=423**\n\nChecking handle.",
        "**Using incarnamind**\n\nChecking server.",
        "**Writing the summary**\n\nDrafting.",
      ],
      content: [],
    });
    reply("Summarised safely.");
  } else if (mode === "conv-summarize-folder") {
    const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
    let version = prompt.match(/This note is empty \(version: ([^)]+)\)/)?.[1] ?? "";
    let folderId = prompt.match(/folderId: ([^,)]+)/)?.[1] ?? "";
    const skillDisabled = process.argv.some(
      (arg) =>
        arg.includes("skills.config") && arg.includes("incarnamind") && arg.includes("false"),
    );
    const waitTell = () => new Promise((resolve) => setTimeout(resolve, 250));
    item(true, { type: "agentMessage", id: "msg-comm-1", text: "", phase: "commentary" });
    notify("item/agentMessage/delta", {
      threadId: thread,
      turnId: turn,
      itemId: "msg-comm-1",
      delta: "Reading the Harbour reports.",
    });
    await waitTell();
    item(false, {
      type: "agentMessage",
      id: "msg-comm-1",
      text: "Reading the Harbour reports.",
      phase: "commentary",
    });
    await waitTell();
    const stepLog = [];
    if (!skillDisabled) {
      for (const [idx, cmd] of [
        "ls ~/.agents/skills/incarnamind",
        "cat ~/.agents/skills/incarnamind/SKILL.md",
      ].entries()) {
        stepLog.push("command");
        const exec = {
          type: "commandExecution",
          id: `exec-skill-${idx}`,
          command: `/bin/zsh -lc '${cmd}'`,
          cwd,
          status: "inProgress",
        };
        item(true, exec);
        item(false, { ...exec, status: "completed", exitCode: 0 });
      }
    }
    const mcp = await connectNoteMcp(noteServer);
    try {
      const rsRead = "rs-read";
      item(true, { type: "reasoning", id: rsRead, summary: [], content: [] });
      notify("item/reasoning/summaryTextDelta", {
        threadId: thread,
        turnId: turn,
        itemId: rsRead,
        delta: "**Reading Harbour reports**\n\nOpening the folder passages.",
      });
      item(false, {
        type: "reasoning",
        id: rsRead,
        summary: ["**Reading Harbour reports**\n\nOpening the folder passages."],
        content: [],
      });
      await waitTell();
      if (!folderId) {
        stepLog.push("list_minds");
        const listed = await mcp.call("list_minds", {});
        const foldersList = listed?.structuredContent?.folders ?? [];
        folderId = foldersList[0]?.id ?? "";
      }
      if (!version) {
        stepLog.push("read_mind");
        const read = await mcp.call("read_mind", { mindId, named: true });
        version = read?.structuredContent?.version ?? "";
      }
      stepLog.push("read_passages");
      await mcp.call("read_passages", { folderId, part: 1, cited: true });
      const rsWrite = "rs-write";
      item(true, { type: "reasoning", id: rsWrite, summary: [], content: [] });
      notify("item/reasoning/summaryTextDelta", {
        threadId: thread,
        turnId: turn,
        itemId: rsWrite,
        delta: "**Writing the summary**\n\nAdding the summary to the note.",
      });
      item(false, {
        type: "reasoning",
        id: rsWrite,
        summary: ["**Writing the summary**\n\nAdding the summary to the note."],
        content: [],
      });
      await waitTell();
      stepLog.push("propose_changes");
      await mcp.call("propose_changes", {
        mindId,
        version,
        changes: [{ paragraph: "¶0+", text: "Summary of Harbour." }],
      });
      note("summarize-steps.jsonl", { mindId, steps: stepLog });
    } finally {
      mcp.close();
    }
    reply("Summarised Harbour.");
  } else if (prompt.startsWith("slow:")) {
    await new Promise((resolve) => setTimeout(resolve, Number(prompt.slice(5))));
    reply(`Answered: ${prompt}`);
  } else {
    reply(prompt === "" ? "Done." : "Done.");
  }
  return true;
}

const lines = createInterface({ input: process.stdin });
lines.on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.method === undefined) {
    note("answers.jsonl", message);
    waiting.get(message.id)?.(message.result ?? {});
    waiting.delete(message.id);
    return;
  }
  note("requests.jsonl", { method: message.method, params: message.params ?? null });
  const answer = (result) => say({ id: message.id, result });
  const fail = (text, code = -32600) => say({ id: message.id, error: { code, message: text } });
  const { params = {} } = message;
  const mode = modeNow();
  if (message.method === "initialize")
    answer({ userAgent: "fake/0.170.0", codexHome: process.env.CODEX_HOME ?? "" });
  else if (message.method === "initialized") return;
  else if (message.method === "model/list")
    answer({
      data: [
        {
          id: "gpt-6.2-sol",
          model: "gpt-6.2-sol",
          displayName: "GPT-6.2 Sol",
          description: "",
          hidden: false,
          isDefault: true,
        },
        {
          id: "hidden",
          model: "codex-auto-review",
          displayName: "Review",
          description: "",
          hidden: true,
          isDefault: false,
        },
      ],
      nextCursor: null,
    });
  else if (message.method === "thread/start" || message.method === "thread/resume") {
    if (message.method === "thread/resume" && mode === "resume-broken") {
      fail("failed to load rollout: database is locked", -32603);
      return;
    }
    if (message.method === "thread/resume" && !threads().includes(params.threadId)) {
      fail(`no rollout found for thread id ${params.threadId}`);
      return;
    }
    thread = params.threadId ?? randomUUID();
    cwd = params.cwd ?? cwd;
    if (params.config?.mcp_servers?.incarnamind_note) {
      noteServer = params.config.mcp_servers.incarnamind_note;
    }
    if (modeFile !== "") appendFileSync(beside("cwds"), `${process.cwd()}\n${cwd}\n`);
    if (message.method === "thread/start") {
      keepThreads([...threads(), thread]);
      writeFileSync(beside("folders.json"), JSON.stringify({ ...folders(), [thread]: cwd }));
    }
    answer({
      thread: { id: thread },
      model: params.model ?? "gpt-6.2-sol",
      approvalPolicy: mode === "conv-never" ? "never" : "on-request",
      approvalsReviewer: "user",
      sandbox:
        mode === "conv-full"
          ? { type: "dangerFullAccess" }
          : { type: "readOnly", networkAccess: false },
      instructionSources: [],
    });
  } else if (message.method === "thread/read") {
    if (!threads().includes(params.threadId)) fail(`thread not loaded: ${params.threadId}`);
    else answer({ thread: { id: params.threadId, cwd: folders()[params.threadId] ?? "" } });
  } else if (message.method === "thread/memoryMode/set") {
    answer({});
  } else if (message.method === "thread/delete") {
    if (mode === "delete-unsupported") fail("Method not found", -32601);
    else if (!threads().includes(params.threadId))
      fail(`no rollout found for thread id ${params.threadId}`);
    else {
      keepThreads(threads().filter((id) => id !== params.threadId));
      answer({});
    }
  } else if (message.method === "turn/steer") {
    if (turn === null || params.expectedTurnId !== turn) fail("no active turn to steer");
    else {
      steered.push({ id: params.clientUserMessageId, text: params.input?.[0]?.text ?? "" });
      answer({ turnId: turn });
      steeredNow();
    }
  } else if (message.method === "turn/start") {
    turn = randomUUID();
    answer({ turn: { id: turn, status: "inProgress", items: [] } });
    notify("turn/started", { threadId: thread, turn: { id: turn, status: "inProgress" } });
    const text = params.input?.[0]?.text ?? "";
    item(true, {
      type: "userMessage",
      id: randomUUID(),
      clientId: params.clientUserMessageId ?? null,
      content: [{ type: "text", text }],
    });
    const finished = await act(params.clientUserMessageId ? "" : mode, text);
    if (finished) ended();
    turn = null;
  } else fail("Method not found", -32601);
});
lines.on("close", () => process.exit(0));
