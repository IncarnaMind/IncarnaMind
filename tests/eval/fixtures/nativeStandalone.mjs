import { join } from "node:path";
import { createInterface } from "node:readline";

const codex = process.argv.includes("app-server");
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const event = (method, params) => send({ method, params });
const done = (error) =>
  codex
    ? event("turn/completed", {
        turn: error ? { status: "failed", error: { message: error } } : { status: "completed" },
      })
    : send({
        type: "result",
        subtype: error ? "error" : "success",
        is_error: !!error,
        result: error || "hello",
      });
const delta = (id, value) =>
  codex
    ? { method: "item/agentMessage/delta", params: { itemId: id, delta: value } }
    : {
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: value } },
      };
function splitChinese(value, finish) {
  const buffer = Buffer.from(`${JSON.stringify(value)}\n`);
  const at = buffer.indexOf(Buffer.from("你"));
  process.stdout.write(buffer.subarray(0, at + 1));
  setTimeout(() => {
    process.stdout.write(buffer.subarray(at + 1));
    finish();
  }, 20);
}
let prompt = "";
function begin() {
  if (prompt === "hang") return;
  if (prompt === "slow-exit") {
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);
  }
  if (prompt === "invalid") return process.stdout.write("{bad}\n");
  if (prompt === "error") return done("fake error");
  const shell = prompt === "shell" || prompt === "shell-outside";
  const path =
    prompt === "outside" || prompt === "shell-outside"
      ? join(process.cwd(), "..")
      : join(process.cwd(), "file.pdf");
  if (!codex)
    return send({
      type: "control_request",
      request_id: "ask",
      request: {
        subtype: "can_use_tool",
        tool_name: shell ? "Bash" : prompt === "edit" ? "Edit" : "Read",
        input: shell ? { command: `cat ${path}` } : { file_path: path },
      },
    });
  const command = `cat ${path}`;
  const item =
    prompt === "edit"
      ? { id: "edit", type: "fileChange", changes: [{ path }] }
      : {
          id: "read",
          type: "commandExecution",
          command,
          cwd: process.cwd(),
          commandActions: [{ type: "read", command, path }],
        };
  event("item/started", { item });
  const method =
    prompt === "edit" ? "item/fileChange/requestApproval" : "item/commandExecution/requestApproval";
  send({
    id: "ask",
    method,
    params: {
      itemId: item.id,
      command,
      cwd: process.cwd(),
      availableDecisions: ["accept", "decline"],
    },
  });
}
function answered(allowed) {
  if (!allowed) return done("permission denied");
  if (!codex)
    send({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "read",
            name: "Read",
            input: { file_path: join(process.cwd(), "file.pdf") },
          },
        ],
      },
    });
  if (prompt === "chinese")
    return splitChinese(delta("reply", "你好"), () =>
      codex
        ? done()
        : send({ type: "result", subtype: "success", is_error: false, result: "你好" }),
    );
  if (prompt === "multi") {
    send(delta("first", "earlier"));
    if (codex) {
      for (const [id, value] of [
        ["first", "earlier"],
        ["final", "final"],
      ])
        event("item/completed", { item: { id, type: "agentMessage", text: value } });
      return done();
    }
    return send({ type: "result", subtype: "success", is_error: false, result: "final" });
  }
  send(delta("reply", "hello"));
  done();
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (codex) {
    if (msg.method === "initialize") send({ id: msg.id, result: {} });
    if (msg.method === "thread/start") send({ id: msg.id, result: { thread: { id: "thread" } } });
    if (msg.method === "turn/start") {
      prompt = msg.params.input[0].text;
      send({ id: msg.id, result: { turn: { id: "turn" } } });
      begin();
    }
    if (msg.id === "ask" && msg.result) answered(msg.result.decision === "accept");
  } else if (msg.type === "user") {
    prompt = msg.message.content;
    begin();
  } else if (msg.type === "control_response") answered(msg.response.response.behavior === "allow");
});
