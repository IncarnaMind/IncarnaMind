// Stands in for the User's Codex command line in tests of the check run in the background (#3639),
// and, as `app-server`, of a Note's conversation (./fakeCodexAppServer.mjs, #3653):
// `--version` and `login status` as `codex` answers them, `debug models --bundled` with a small
// catalog, `debug prompt-input` listing the tools the settings it is given would offer, and `exec`
// printing Codex's JSON event stream. Like Codex, it starts IncarnaMind's server from its `-c
// mcp_servers.incarnamind.*` settings, in a process group of its own, with only the variables
// `env_vars` names, and offers code mode's tools unless the catalog turned them off. What it does
// is read from the file INCARNAMIND_TEST_OWN_AI_MODE_FILE names, at each start: "check" (the
// default) marks every sentence it is given as not found; "wait" runs until it is stopped, writing
// its own and its server's process ids beside the mode file; "outside" asks for a command of its
// own; "unreadable" prints a line that isn't JSON; "limit" ends as a plan's limit does; "late"
// exits before its turn starts, "late-debug" first prints debug lines, as with RUST_LOG set, and
// puts the grant in its last line, and "late-split" splits a Chinese character of its error
// across two writes; "slow-preflight" lists its tools only once stopped; "old" is 0.169.0; "signed-out" isn't signed in; "extra-tool" offers
// a tool of its own in the preflight; "renamed" no longer knows the feature shell_snapshot, as a
// later Codex might; "bad-catalog" prints a catalog that isn't one; "other-tool" and "other-server"
// call an IncarnaMind Tool it wasn't allowed, or another server's; "early-item" prints an item
// before its turn starts; "resources" lists every server's resources, finding none, and lists and
// reads IncarnaMind's, as Codex 0.170.0 reports them, then checks; "resource-list-elsewhere" lists
// every server's and finds another server's, and "resource-list-unreadable" ends such a list with a
// result that can't be read; "resource-read-codex" and "resource-list-other" show a read under
// Codex's own name and a list naming another server; "stall" goes silent after its turn starts; "slow" thinks for
// ever. As Codex 0.178 shows a call it refused, having no tool by its name (#4348): "check-bare"
// calls report_check once by its bare name before calling it right, "check-bare-loop" calls it so
// for ever, "check-bare-no-id" too in items with no id, "check-bare-between" calls it so and then
// check_mind_yourself right, for ever, and "check-call:<name>" calls <name> and waits;
// "check-bare-ran" shows a call by the bare name that ran, as no Codex of today does, and waits.
// "rules-unread" doesn't read the settings of its working folder.
//
// Each run writes the instructions it was given beside the mode file, as "<mode file>.instructions".
//
// Like Codex 0.170.0, it refuses a feature it doesn't know.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { LIMIT_WORDS } from "./codexLimitWords.mjs";
import { whileHeld } from "./whileHeld.mjs";

const args = process.argv.slice(2);
/** Whether sentences are mostly Chinese: a Chinese character stands for about a word. */
const writtenInChinese = (sentences) => {
  const text = sentences.map((each) => each.text).join("\n");
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return han > 0 && han >= (text.match(/\p{Script=Latin}+/gu)?.length ?? 0);
};
/** Writes a file beside the mode file whole before a test can see it. */
const publish = (name, text) => {
  const file = join(dirname(modeFile), name);
  writeFileSync(`${file}.part`, text);
  renameSync(`${file}.part`, file);
};
const modeFile = process.env.INCARNAMIND_TEST_OWN_AI_MODE_FILE ?? "";
let mode = "check";
try {
  mode = readFileSync(modeFile, "utf8").trim() || mode;
} catch {
  // No file: the default.
}
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

if (args[0] === "--version") {
  console.log(mode === "old" ? "codex-cli 0.169.0" : "codex-cli 0.170.0");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "status") {
  if (mode.startsWith("slow-login:"))
    await new Promise((r) => setTimeout(r, Number(mode.slice(11))));
  process.exit(mode === "signed-out" ? 1 : 0);
}
// A Note's conversation (#3653): the app-server, which never returns from here.
if (args[0] === "app-server") {
  await import("./fakeCodexAppServer.mjs");
  await new Promise(() => {});
}

const CATALOG = {
  models: [
    { slug: "gpt-6.2-sol", priority: 1, visibility: "list", supported_in_api: true },
    { slug: "gpt-6-luna", priority: 7, visibility: "list", supported_in_api: true },
    { slug: "codex-auto-review", priority: 43, visibility: "hide", supported_in_api: true },
  ].map((model) => ({
    ...model,
    tool_mode: "code_mode_only",
    apply_patch_tool_type: "freeform",
    multi_agent_version: "v2",
    experimental_supported_tools: ["clock"],
    supports_search_tool: true,
  })),
};
if (args[0] === "debug" && args[1] === "models" && args[2] === "--bundled") {
  if (mode === "bad-catalog") console.log("not a catalog");
  else say(CATALOG);
  process.exit(0);
}

/** The features this stand-in knows: those Codex 0.170.0's `codex features list` names that the run uses, and more. */
const FEATURES = new Set(
  "agent_message_board agent_message_board_mcp analytics_plan_history api_key_cyber_access_programs api_key_model_discovery app_server_websocket_compression apply_patch_streaming_events apps apps_early_resource_discovery artifact async_compaction async_compaction_root_only auth_elicitation background_paginated_rollout_migration bedrock_setup_wizard browser_annotation_api browser_use browser_use_external browser_use_full_cdp_access chronicle cli_daybreak cli_resume_account_check code_mode code_mode_host code_mode_host_grpc code_mode_host_output_truncation code_mode_interrupt code_mode_only code_mode_only_strict_3p_tools code_mode_prewarm code_mode_tool_search codex_apps_mcp_2026_07_28 command_sessions_world_state compaction_image_budget computer_use concurrent_reasoning_summaries content_item_kinds context_management credential_masking critical_path_timing current_time_reminder cwd_relative_turn_diffs daemon_auto_start daybreak_program_propagation default_mode_request_user_input defer_mailbox_preemption deferred_executor deferred_tool_world_state enable_mcp_apps enable_request_compression exec_permission_approvals executed_tool_call_metadata executor_capability_discovery executor_capability_discovery_v2 external_agent_memory_import fast_mode gateway_setup_wizard gcp_setup_wizard goals guardian_approval hooks image_generation in_app_browser in_app_chat in_app_dictation in_app_local_automation in_app_updates in_app_voice local_thread_store_compression memories multi_agent multi_agent_v2 plugin_sharing plugins remote_plugin request_permissions_tool shell_snapshot shell_snapshot_v2 shell_tool skill_mcp_dependency_install skill_search sleep_tool tool_suggest unified_exec use_agent_identity view_image workspace_dependencies".split(
    " ",
  ),
);
if (mode === "renamed") FEATURES.delete("shell_snapshot");
for (let at = 0; at < args.length; at++) {
  if ((args[at] === "--disable" || args[at] === "--enable") && !FEATURES.has(args[at + 1])) {
    console.error(`Error: Unknown feature flag: ${args[at + 1]}`);
    process.exit(1);
  }
}

/** Settings from `CODEX_HOME/config.toml` (unless `--ignore-user-config`), then `-c key=value`. */
const settings = new Map();
const configTomlPath =
  !args.includes("--ignore-user-config") && process.env.CODEX_HOME
    ? join(process.env.CODEX_HOME, "config.toml")
    : "";
const configToml =
  configTomlPath && existsSync(configTomlPath) ? readFileSync(configTomlPath, "utf8") : "";
if (configToml !== "") {
  for (const rawLine of configToml.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("[")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (key !== "model" && key !== "model_provider") continue;
    const raw = line.slice(eq + 1).trim();
    try {
      settings.set(key, JSON.parse(raw));
    } catch {
      settings.set(key, raw);
    }
  }
}
for (let at = 0; at < args.length; at++) {
  if (args[at] !== "-c") continue;
  const [key, ...rest] = String(args[at + 1]).split("=");
  const raw = rest.join("=");
  let value = raw;
  try {
    value = JSON.parse(raw);
  } catch {
    // A table or a bare word: kept as written.
  }
  settings.set(key, value);
}
// Like Codex, the settings in the working folder's `.codex`, below `-c`, once that folder is trusted.
const folderConfig = join(process.cwd(), ".codex", "config.toml");
const trusted = /="?trusted"?}/.test(String(settings.get("projects") ?? ""));
if (trusted && mode !== "rules-unread" && existsSync(folderConfig)) {
  const said = /^developer_instructions = (.*)$/m.exec(readFileSync(folderConfig, "utf8"));
  if (said && !settings.has("developer_instructions")) {
    settings.set("developer_instructions", JSON.parse(said[1]));
  }
}
const developer = {
  type: "message",
  role: "developer",
  content: [{ type: "input_text", text: settings.get("developer_instructions") ?? "" }],
};
const activeModelProvider = settings.get("model_provider");
if (
  typeof activeModelProvider === "string" &&
  activeModelProvider !== "" &&
  activeModelProvider !== "openai" &&
  configToml !== "" &&
  !configToml.includes(`[model_providers.${JSON.stringify(activeModelProvider)}]`) &&
  !configToml.includes(`[model_providers.${activeModelProvider}]`)
) {
  console.error(`Error: Unknown model_provider: ${activeModelProvider}`);
  process.exit(1);
}
const setting = (key) => settings.get(`mcp_servers.incarnamind.${key}`);

/** What Codex gives every server it starts, besides the variables `env_vars` names. */
const BASE_ENV =
  process.platform === "win32"
    ? [
        "PATH",
        "PATHEXT",
        "SYSTEMROOT",
        "SystemRoot",
        "COMSPEC",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
      ]
    : ["PATH", "HOME", "TMPDIR", "LANG", "USER", "LOGNAME"];

/** IncarnaMind's server, started as Codex starts one: its own process group, the named variables only. */
async function server() {
  const env = {};
  for (const name of BASE_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
  for (const name of setting("env_vars") ?? []) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  const child = spawn(setting("command"), setting("args") ?? [], {
    env,
    stdio: ["pipe", "pipe", "ignore"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  const waiting = new Map();
  let next = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  });
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await call("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "fake-codex", version: "0.170.0" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const listed = (await call("tools/list", {})).result?.tools ?? [];
  const enabled = setting("enabled_tools");
  const tools = listed
    .map((tool) => tool.name)
    .filter((name) => !enabled || enabled.includes(name));
  return {
    child,
    tools,
    async use(name, input) {
      const reply = await call("tools/call", { name, arguments: input });
      return reply.result?.structuredContent;
    },
    close() {
      child.stdin.end();
    },
  };
}

/** What the catalog it was given leaves the model besides the server's Tools. */
function ownTools() {
  const file = settings.get("model_catalog_json");
  const model = settings.get("model") ?? "gpt-6.2-sol";
  const entry = (file ? JSON.parse(readFileSync(file, "utf8")) : CATALOG).models.find(
    (each) => each.slug === model,
  );
  const tools = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];
  if (entry?.tool_mode !== "direct") tools.push("exec", "wait");
  if (entry?.apply_patch_tool_type) tools.push("apply_patch");
  if (mode === "extra-tool") tools.push("request_user_input");
  return tools;
}

if (args[0] === "debug" && args[1] === "prompt-input") {
  if (mode === "slow-preflight") {
    publish("preflight-pid", String(process.pid));
    setInterval(() => undefined, 1000);
    await new Promise(() => undefined);
  }
  const file = settings.get("model_catalog_json");
  const model = settings.get("model") ?? "gpt-6.2-sol";
  const entry = (file ? JSON.parse(readFileSync(file, "utf8")) : CATALOG).models.find(
    (each) => each.slug === model,
  );
  const started = await server();
  say(
    entry?.use_responses_lite === false
      ? [developer, { type: "message", role: "user", content: [] }]
      : [
          {
            type: "additional_tools",
            role: "developer",
            tools: [
              { type: "namespace", name: "functions", tools: ownTools().map((name) => ({ name })) },
              {
                type: "namespace",
                name: "mcp__incarnamind",
                tools: started.tools.map((name) => ({ name })),
              },
            ],
          },
          developer,
          { type: "message", role: "user", content: [] },
        ],
  );
  started.close();
  process.exit(0);
}

if (args[0] !== "exec") process.exit(2);
if (modeFile !== "") {
  publish(`${basename(modeFile)}.instructions`, settings.get("developer_instructions") ?? "");
}
let prompt = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) prompt += chunk;
if (mode === "late") {
  console.error("Error: unknown configuration field `sqlite_homes` in -c/--config override");
  process.exit(1);
}
if (mode === "late-debug") {
  for (let at = 0; at < 50; at++)
    console.error(`2026-11-24T00:00:00Z DEBUG codex_core: line ${at} DEBUG-MARKER`);
  console.error(`Error: ${"x".repeat(280)}${process.env.INCARNAMIND_AGENT_TOKEN ?? ""} end`);
  process.exit(1);
}
if (mode === "late-split") {
  const error = Buffer.from("Error: 配置无效\n");
  process.stderr.write(error.subarray(0, 9));
  await new Promise((resolve) => setTimeout(resolve, 200));
  process.stderr.write(error.subarray(9), () => process.exit(1));
  await new Promise(() => undefined);
}
const started = await server();
say({ type: "thread.started", thread_id: "00000000-0000-7000-8000-000000000000" });
if (mode === "pre-turn-error") {
  say({
    type: "item.completed",
    item: {
      id: "item_0",
      type: "error",
      message:
        "Model metadata for `deepseek-flash` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.",
    },
  });
}
if (mode === "unknown-event") {
  say({ type: "thread.status.changed", status: "active" });
}
if (mode === "early-item") {
  say({
    type: "item.completed",
    item: { id: "item_early", type: "agent_message", text: "Early." },
  });
  setInterval(() => undefined, 1000);
}
say({ type: "turn.started" });
if (mode === "unknown-event") {
  say({ type: "rate_limits.updated", remaining: 99 });
}
let item = 0;
const message = (text) =>
  say({ type: "item.completed", item: { id: `item_${item++}`, type: "agent_message", text } });
const refused = (tool, shown = { id: `item_${item++}` }) =>
  say({ type: "item.completed", item: { ...shown, type: "tool_call", tool } });
if (mode.startsWith("check-call:")) {
  refused(mode.slice("check-call:".length));
  setInterval(() => undefined, 1000);
} else if (mode === "unknown-item-event") {
  say({
    type: "item.unknown",
    item: { id: `item_${item++}`, type: "command_execution", command: "ls" },
  });
  setInterval(() => undefined, 1000);
} else if (mode === "auth-failed") {
  say({ type: "error", message: "Unauthorized: invalid_api_key" });
  say({ type: "turn.failed", error: { message: "Unauthorized: invalid_api_key" } });
  started.close();
} else if (mode === "wait") {
  message("Looking at your note.");
  publish("pids", `${process.pid} ${started.child.pid}`);
  setInterval(() => undefined, 1000);
} else if (mode === "outside") {
  say({
    type: "item.started",
    item: {
      id: `item_${item++}`,
      type: "command_execution",
      command: "touch PLANTED",
      status: "in_progress",
    },
  });
  setInterval(() => undefined, 1000);
} else if (mode === "unreadable") {
  process.stdout.write("Codex says hello\n");
  setInterval(() => undefined, 1000);
} else if (mode === "other-tool" || mode === "other-server") {
  const tool = mode === "other-tool" ? "create_mind" : "search";
  const server = mode === "other-tool" ? "incarnamind" : "elsewhere";
  say({
    type: "item.started",
    item: {
      id: `item_${item++}`,
      type: "mcp_tool_call",
      server,
      tool,
      arguments: {},
      status: "in_progress",
    },
  });
  setInterval(() => undefined, 1000);
} else if (mode === "resource-list-elsewhere" || mode === "resource-list-unreadable") {
  // A list naming no server, as Codex 0.170.0 ends it when another server holds a resource, and
  // one whose result can't be read.
  const call = {
    id: `item_${item++}`,
    type: "mcp_tool_call",
    server: "codex",
    tool: "list_mcp_resources",
    arguments: {},
  };
  const text =
    mode === "resource-list-elsewhere"
      ? JSON.stringify({ resources: [{ server: "other", uri: "other://memo", name: "memo" }] })
      : "not a listing";
  say({ type: "item.started", item: { ...call, status: "in_progress" } });
  say({
    type: "item.completed",
    item: {
      ...call,
      result: { content: [{ type: "text", text }] },
      error: null,
      status: "completed",
    },
  });
  setInterval(() => undefined, 1000);
} else if (mode === "resource-read-codex" || mode === "resource-list-other") {
  const call = {
    "resource-read-codex": {
      server: "codex",
      tool: "read_mcp_resource",
      arguments: { uri: "x://y" },
    },
    "resource-list-other": {
      server: "codex",
      tool: "list_mcp_resources",
      arguments: { server: "elsewhere" },
    },
  }[mode];
  say({
    type: "item.started",
    item: { id: `item_${item++}`, type: "mcp_tool_call", ...call, status: "in_progress" },
  });
  setInterval(() => undefined, 1000);
} else if (mode === "stall") {
  setInterval(() => undefined, 1000);
} else if (mode === "slow") {
  setInterval(
    () =>
      say({ type: "item.completed", item: { id: `item_${item++}`, type: "reasoning", text: "" } }),
    100,
  );
} else if (mode === "limit") {
  say({ type: "error", message: LIMIT_WORDS });
  say({ type: "turn.failed", error: { message: LIMIT_WORDS } });
  started.close();
} else {
  const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1];
  const use = async (tool, input) => {
    const id = `item_${item++}`;
    const call = { id, type: "mcp_tool_call", server: "incarnamind", tool, arguments: input };
    say({ type: "item.started", item: { ...call, status: "in_progress" } });
    const result = await started.use(tool, input);
    say({ type: "item.completed", item: { ...call, status: "completed" } });
    return result;
  };
  if (mode === "resources") {
    // A list naming no server, as Codex 0.170.0 ends it with IncarnaMind's server alone.
    const all = {
      id: `item_${item++}`,
      type: "mcp_tool_call",
      server: "codex",
      tool: "list_mcp_resources",
      arguments: {},
    };
    say({ type: "item.started", item: { ...all, status: "in_progress" } });
    say({
      type: "item.completed",
      item: {
        ...all,
        result: { content: [{ type: "text", text: JSON.stringify({ resources: [] }) }] },
        error: null,
        status: "completed",
      },
    });
    for (const call of [
      { server: "incarnamind", tool: "list_mcp_resources", arguments: { server: "incarnamind" } },
      {
        server: "incarnamind",
        tool: "list_mcp_resource_templates",
        arguments: { server: "incarnamind" },
      },
      {
        server: "incarnamind",
        tool: "read_mcp_resource",
        arguments: { server: "incarnamind", uri: "x://y" },
      },
    ]) {
      const shown = { id: `item_${item++}`, type: "mcp_tool_call", ...call };
      say({ type: "item.started", item: { ...shown, status: "in_progress" } });
      say({ type: "item.completed", item: { ...shown, status: "completed" } });
    }
  }
  if (mode === "flood" || mode === "kept-flood") {
    // What only says Codex is working, and what is read and let go (#3955): its thinking, and a
    // message's words as they come.
    for (let n = 0; n < 40; n++) {
      say({
        type: "item.completed",
        item: { id: `item_${item++}`, type: "reasoning", text: "r".repeat(10_000) },
      });
      say({
        type: "item.updated",
        item: { id: "item_said", type: "agent_message", text: "w".repeat(10_000) },
      });
    }
    if (mode === "kept-flood")
      for (let n = 0; n < 8; n++)
        say({
          type: "item.completed",
          item: { id: `item_${item++}`, type: "agent_message", text: "k".repeat(2_000) },
        });
  }
  const given = await use("check_mind_yourself", { mindId });
  // In the note's language, as report_check takes an explanation (#3886).
  const noteInChinese = writtenInChinese(given.sentences);
  if (mode === "check-bare") {
    refused("report_check");
    // The app hears of the refusal on this program's output and of the report over MCP.
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await whileHeld(modeFile);
  if (mode === "check-bare-loop") {
    await new Promise(() => setInterval(() => refused("report_check"), 20));
  }
  if (mode === "check-bare-no-id") {
    await new Promise(() => setInterval(() => refused("report_check", {}), 20));
  }
  if (mode === "check-bare-ran") {
    refused("report_check", { id: `item_${item++}`, status: "completed" });
    await new Promise(() => setInterval(() => undefined, 1000));
  }
  if (mode === "check-bare-between") {
    for (;;) {
      refused("report_check");
      await use("check_mind_yourself", { mindId });
    }
  }
  if (modeFile && existsSync(`${modeFile}.codex-gate`)) {
    publish("codex-at", "1");
    while (!existsSync(`${modeFile}.codex-release`)) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
  await use("report_check", {
    mindId,
    task: given.task,
    results: given.sentences.map((sentence) => ({
      n: sentence.n,
      verdict: "not found",
      explanation: noteInChinese ? "没有文档这样写。" : "No Document says so.",
    })),
  });
  message("Checked.");
  say({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } });
  started.close();
}
