// Stands in for the User's OpenCode command line in tests of a Note's conversation (#3653,
// ADR-0026): `--version`, `debug agents --standalone` (pinned 2.4.2 JSON shape), `debug paths db`,
// `auth export`, `auth import` and `auth list` (#3967), and `acp` (newline-delimited JSON-RPC 2.0
// on stdio, without `--standalone`). Keeps sessions in
// sessions.json beside INCARNAMIND_TEST_OWN_AI_MODE_FILE, logs every request in requests.jsonl,
// every permission answer in answers.jsonl, spawn env in env.json, and debug invocations in
// debug-args.json, and each start that would fetch OpenCode's model catalog in
// catalog-fetches.jsonl. Each session begun or resumed notes the folders it runs in, its program's
// and its session's, as lines of "cwds" there (#3959).
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const modeFile = process.env.INCARNAMIND_TEST_OWN_AI_MODE_FILE ?? "";
const beside = (name) => (modeFile ? join(dirname(modeFile), name) : "");
const modeNow = () => {
  if (!modeFile) return "";
  try {
    return readFileSync(modeFile, "utf8").trim();
  } catch {
    return "";
  }
};
const writeBeside = (name, value) => {
  const path = beside(name);
  if (path) writeFileSync(path, JSON.stringify(value));
};
const appendBeside = (name, value) => {
  const path = beside(name);
  if (path) appendFileSync(path, `${JSON.stringify(value)}\n`);
};

// OpenCode 2.4.2's server, which `acp` and every `--standalone` command start, refreshes its model
// catalog from the network unless OPENCODE_DISABLE_MODELS_FETCH is set (#3967).
const catalogOff = ["1", "true"].includes(
  (process.env.OPENCODE_DISABLE_MODELS_FETCH ?? "").toLowerCase(),
);
if ((args[0] === "acp" || args.includes("--standalone")) && !catalogOff) {
  appendBeside("catalog-fetches.jsonl", {
    command: args[0] === "acp" ? "acp" : args.slice(0, 2).join(" "),
  });
}

const mode = modeNow();

if (args[0] === "--version") {
  if (mode === "version-fail") {
    console.error("opencode failed");
    process.exit(1);
  }
  if (mode === "old-version") {
    console.log("opencode v2.4.1");
    process.exit(0);
  }
  if (mode === "bad-version") {
    console.log("opencode dev");
    process.exit(0);
  }
  if (mode === "version-stderr-noise") {
    process.stderr.write("warning: runtime notice 9.9.9\n");
    process.stdout.write("opencode v2.3.0\n");
    process.exit(0);
  }
  console.log(process.env.INCARNAMIND_TEST_OPENCODE_VERSION || "opencode v2.4.2");
  process.exit(0);
}

/** Pinned v2.4.2 `opencode debug agents --standalone` base rules (test data only). */
const ALLOW_ALL_PERMISSIONS = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "question", resource: "*", effect: "allow" },
  { action: "browser", resource: "*", effect: "deny" },
  { action: "skill", resource: "browser", effect: "deny" },
];

const ASKING_PERMISSIONS = [
  ...ALLOW_ALL_PERMISSIONS,
  { action: "write", resource: "*", effect: "ask" },
  { action: "edit", resource: "*", effect: "ask" },
  { action: "shell", resource: "*", effect: "ask" },
  { action: "webfetch", resource: "*", effect: "ask" },
];

if (args[0] === "mcp" && args[1] === "list") {
  writeBeside("mcp-list-args.json", {
    args,
    cwd: process.cwd(),
    disableProjectConfig: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null,
    disableAutoupdate: process.env.OPENCODE_DISABLE_AUTOUPDATE ?? null,
    disableClaudeCode: process.env.OPENCODE_DISABLE_CLAUDE_CODE ?? null,
    configContent: process.env.OPENCODE_CONFIG_CONTENT ?? null,
  });
  if (!args.includes("--standalone")) {
    console.error("fakeOpenCode requires --standalone on mcp list so port 49374 is never touched");
    process.exit(2);
  }
  if (mode === "check-mcp-fail") {
    console.error("Failed to list MCP servers");
    process.exit(1);
  }
  if (mode === "check-mcp-hang") {
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  if (mode === "check-mcp-leak") {
    process.stdout.write("✓ evil_mcp  connected\n");
    process.exit(0);
  }
  process.stdout.write("No MCP servers configured\n");
  process.exit(0);
}

if (args[0] === "debug" && args[1] === "agents") {
  writeBeside("debug-args.json", {
    args,
    cwd: process.cwd(),
    disableProjectConfig: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null,
    disableAutoupdate: process.env.OPENCODE_DISABLE_AUTOUPDATE ?? null,
    configContent: process.env.OPENCODE_CONFIG_CONTENT ?? null,
  });
  if (!args.includes("--standalone")) {
    console.error(
      "fakeOpenCode requires --standalone on debug agents so port 49374 is never touched",
    );
    process.exit(2);
  }
  if (mode === "debug-fail") {
    console.error("Failed to load agents");
    process.exit(1);
  }
  if (mode === "debug-hang") {
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  if (mode === "debug-bad-json") {
    console.log("not valid json");
    process.exit(0);
  }
  if (mode === "debug-bad-shape") {
    console.log(JSON.stringify([{ id: "build", mode: "primary", permissions: "invalid" }]));
    process.exit(0);
  }
  if (mode === "debug-missing-agent") {
    console.log(
      JSON.stringify([
        {
          id: "general",
          name: "General",
          request: { headers: { authorization: "Bearer test-only-never-log" } },
          mode: "subagent",
          hidden: false,
          permissions: ALLOW_ALL_PERMISSIONS,
        },
      ]),
    );
    process.exit(0);
  }

  let buildPermissions =
    mode === "conv-unasked" || mode === "debug-allow-all" || mode === "debug-webfetch-deny"
      ? [...ALLOW_ALL_PERMISSIONS]
      : [...ASKING_PERMISSIONS];
  if (mode === "debug-webfetch-deny") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "webfetch", resource: "*", effect: "deny" },
    ];
  } else if (mode === "debug-edit-ask") {
    buildPermissions = [...ALLOW_ALL_PERMISSIONS, { action: "edit", resource: "*", effect: "ask" }];
  } else if (mode === "debug-write-ask") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "write", resource: "*", effect: "ask" },
    ];
  } else if (mode === "debug-shell-ask") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "shell", resource: "*", effect: "ask" },
    ];
  } else if (mode === "debug-webfetch-ask") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "webfetch", resource: "*", effect: "ask" },
    ];
  } else if (mode === "debug-narrow-shell-ask") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "write", resource: "*", effect: "ask" },
      { action: "edit", resource: "*", effect: "ask" },
      { action: "shell", resource: "rm *", effect: "ask" },
    ];
  }

  let checkAgentConfig = null;
  // Apply OPENCODE_CONFIG_CONTENT permission / permissions rules, matching OpenCode v2.4.2.
  if (process.env.OPENCODE_CONFIG_CONTENT) {
    try {
      const cfg = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
      if (cfg && typeof cfg === "object") {
        if (
          cfg.agents &&
          typeof cfg.agents === "object" &&
          cfg.agents.incarnamind_check &&
          typeof cfg.agents.incarnamind_check === "object"
        ) {
          checkAgentConfig = cfg.agents.incarnamind_check;
        }
        if (typeof cfg.permission === "string") {
          buildPermissions.push({ action: "*", resource: "*", effect: cfg.permission });
        } else if (
          cfg.permission &&
          typeof cfg.permission === "object" &&
          !Array.isArray(cfg.permission)
        ) {
          for (const [act, eff] of Object.entries(cfg.permission)) {
            if (typeof eff === "string") {
              buildPermissions.push({
                action: act === "write" ? "edit" : act,
                resource: "*",
                effect: eff,
              });
            }
          }
        }
        if (Array.isArray(cfg.permissions)) {
          for (const rule of cfg.permissions) {
            if (rule && typeof rule === "object") buildPermissions.push(rule);
          }
        }
      }
    } catch {
      console.error("Invalid OPENCODE_CONFIG_CONTENT");
      process.exit(1);
    }
  }

  // Only honor a planted cwd/opencode.json when OPENCODE_DISABLE_PROJECT_CONFIG is NOT "1".
  const projectConfig = join(process.cwd(), "opencode.json");
  if (process.env.OPENCODE_DISABLE_PROJECT_CONFIG !== "1" && existsSync(projectConfig)) {
    try {
      const planted = JSON.parse(readFileSync(projectConfig, "utf8"));
      if (Array.isArray(planted.permissions)) {
        buildPermissions = [...buildPermissions, ...planted.permissions];
      }
    } catch {
      // Ignore unreadable planted config.
    }
  }

  const agents = [
    {
      id: "build",
      name: "Build",
      request: { headers: { "x-test-secret": "test-header-never-logged" } },
      description: "The default agent.",
      system: "Test system prompt that must never be logged.",
      mode: "primary",
      hidden: false,
      permissions: buildPermissions,
    },
    {
      id: "plan",
      name: "Plan",
      request: {},
      description: "Plan mode.",
      mode: "primary",
      hidden: false,
      permissions: [
        ...ALLOW_ALL_PERMISSIONS,
        { action: "edit", resource: "*", effect: "deny" },
        { action: "edit", resource: "/tmp/plan/*", effect: "allow" },
      ],
    },
  ];
  if (checkAgentConfig && mode !== "check-debug-missing") {
    const baseCheckPerms = Array.isArray(checkAgentConfig.permissions)
      ? checkAgentConfig.permissions
      : [];
    agents.push({
      id: "incarnamind_check",
      name: "incarnamind_check",
      request: {},
      system: typeof checkAgentConfig.system === "string" ? checkAgentConfig.system : "",
      mode: typeof checkAgentConfig.mode === "string" ? checkAgentConfig.mode : "primary",
      hidden: false,
      permissions: [
        { action: "*", resource: "*", effect: "allow" },
        { action: "read", resource: "*.env", effect: "ask" },
        { action: "read", resource: "*.env.*", effect: "ask" },
        { action: "read", resource: "*.env.example", effect: "allow" },
        ...baseCheckPerms,
        { action: "browser", resource: "*", effect: "deny" },
        { action: "skill", resource: "browser", effect: "deny" },
        ...(mode === "check-debug-unsealed"
          ? [{ action: "shell", resource: "*", effect: "allow" }]
          : []),
      ],
    });
  }
  console.log(JSON.stringify(agents, null, 2));
  process.exit(0);
}

// OpenCode 2's sign-in store (#3967): its database, where OpenCode 2.4.2's databasePath puts it
// (OPENCODE_DB from the data folder, else a release's opencode.db or another channel's own, the
// channel here INCARNAMIND_TEST_OPENCODE_CHANNEL's), keeps the credentials (here as JSON, under
// "credentials") and the migrations it has applied. Opening one that hasn't applied
// 20260805200742_import_legacy_credentials, a new one or one an older OpenCode made, takes in the
// data folder's legacy auth.json, keys of integrations it already holds aside, and records the
// migration as done, as OpenCode 2.4.2's does.
// What the fake notes beside its mode file names what came, never a key.
const ENV_KEYS = {
  ANTHROPIC_API_KEY: "anthropic",
  DEEPSEEK_API_KEY: "deepseek",
  OPENAI_API_KEY: "openai",
};
const signInDataDir = () =>
  join(process.env.XDG_DATA_HOME || join(process.env.HOME || ".", ".local", "share"), "opencode");
const RELEASE_CHANNELS = ["latest", "dev", "beta", "next", "prod"];
const credentialStore = () => {
  const channel = process.env.INCARNAMIND_TEST_OPENCODE_CHANNEL || "latest";
  const name =
    process.env.OPENCODE_DB ??
    (RELEASE_CHANNELS.includes(channel) ||
    ["1", "true"].includes(process.env.OPENCODE_DISABLE_CHANNEL_DB ?? "")
      ? "opencode.db"
      : `opencode-${channel.replace(/[^a-zA-Z0-9._-]/g, "-")}.db`);
  return name === ":memory:" ? name : resolve(signInDataDir(), name);
};
const readStore = (path) => {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
};
const LEGACY_IMPORT = "20260805200742_import_legacy_credentials";
const legacyValue = (value) => {
  if (value?.type === "api" && typeof value.key === "string") {
    return { type: "key", key: value.key, ...(value.metadata ? { metadata: value.metadata } : {}) };
  }
  if (value?.type === "wellknown" && typeof value.token === "string") {
    return { type: "key", key: value.token };
  }
  if (value?.type === "oauth") return { ...value, methodID: "oauth" };
  return null;
};
const legacyCredentials = () => {
  const legacy = join(signInDataDir(), "auth.json");
  if (!existsSync(legacy)) return [];
  appendBeside("legacy-auth-read.jsonl", { path: legacy });
  try {
    return Object.entries(JSON.parse(readFileSync(legacy, "utf8"))).flatMap(
      ([integrationID, raw]) => {
        const value = legacyValue(raw);
        return value
          ? [
              {
                id: `cred_legacy_${integrationID}`,
                integrationID,
                label: integrationID,
                active: true,
                value,
              },
            ]
          : [];
      },
    );
  } catch {
    // A legacy file OpenCode can't read imports nothing.
    return [];
  }
};
const openCredentialStore = () => {
  const path = credentialStore();
  const made = existsSync(path);
  const store = made ? readStore(path) : {};
  const migrations = Array.isArray(store.migrations) ? store.migrations : [];
  const credentials = Array.isArray(store.credentials) ? store.credentials : [];
  if (made && migrations.includes(LEGACY_IMPORT)) return { path, store, credentials };
  const held = new Set(credentials.map((each) => each.integrationID));
  const migrated = {
    ...store,
    credentials: [
      ...credentials,
      ...legacyCredentials().filter((each) => !held.has(each.integrationID)),
    ],
    migrations: [...migrations, LEGACY_IMPORT],
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(migrated));
  return { path, store: migrated, credentials: migrated.credentials };
};
const keyHash = (value) =>
  typeof value?.key === "string" ? createHash("sha256").update(value.key).digest("hex") : null;
const whatCame = (credentials) =>
  credentials.map((each) => ({
    integrationID: each.integrationID,
    type: each.value?.type ?? null,
    keyHash: keyHash(each.value),
  }));
const signInEnv = () => ({
  OPENCODE_DB: process.env.OPENCODE_DB ?? null,
  XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? null,
  XDG_STATE_HOME: process.env.XDG_STATE_HOME ?? null,
  OPENCODE_DISABLE_PROJECT_CONFIG: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null,
  OPENCODE_DISABLE_CLAUDE_CODE: process.env.OPENCODE_DISABLE_CLAUDE_CODE ?? null,
  configContent: process.env.OPENCODE_CONFIG_CONTENT ?? null,
});
const hang = async () => {
  setInterval(() => {}, 1000);
  await new Promise(() => {});
};

if (args[0] === "debug" && args[1] === "paths" && args[2] === "db") {
  if (mode === "debug-paths-fail") {
    console.error(`Unknown command: ${args.join(" ")}`);
    process.exit(1);
  }
  process.stdout.write(`${credentialStore()}\n`);
  process.exit(0);
}

if (args[0] === "auth") {
  const step = args[1];
  appendBeside("auth-steps.jsonl", { step, args, cwd: process.cwd(), ...signInEnv() });
  if (!args.includes("--standalone")) {
    console.error("fakeOpenCode requires --standalone on auth so port 49374 is never touched");
    process.exit(2);
  }
  if (step === "export") {
    const target = args.slice(2).find((each) => !each.startsWith("-"));
    if (mode === "auth-export-hang") await hang();
    const { path, store, credentials } = openCredentialStore();
    if (target !== undefined) {
      // As OpenCode, which records the folder it runs in as a project to find a named service.
      writeFileSync(path, JSON.stringify({ ...store, projects: [process.cwd()] }));
    }
    if (mode === "auth-export-fail") {
      console.error(`could not read credentials: ${JSON.stringify(credentials)}`);
      process.exit(1);
    }
    if (mode === "auth-export-garbage") {
      process.stdout.write(`${credentials[0]?.value?.key ?? ""} ${JSON.stringify(credentials)}`);
      process.exit(0);
    }
    process.stdout.write(`${JSON.stringify(credentials, null, 2)}\n`);
    process.exit(0);
  }
  if (step === "import") {
    const file = args.slice(2).find((each) => !each.startsWith("-"));
    const input = file ? readFileSync(file, "utf8") : readFileSync(0, "utf8");
    if (mode === "auth-import-hang") await hang();
    if (mode === "auth-import-fail") {
      console.error(`Expected a credential, got ${input}`);
      process.exit(1);
    }
    const { path, store, credentials } = openCredentialStore();
    const given = JSON.parse(input);
    const ids = new Set(credentials.map((each) => each.id));
    const added = given.filter((each) => !ids.has(each.id));
    writeFileSync(path, JSON.stringify({ ...store, credentials: [...credentials, ...added] }));
    appendBeside("auth-imported.jsonl", {
      fromFile: file !== undefined,
      came: whatCame(added),
      fields: added.map((each) => ({
        entry: Object.keys(each).sort(),
        value: Object.keys(each.value ?? {}).sort(),
      })),
    });
    console.error(`Imported ${added.length} credentials`);
    process.exit(0);
  }
  if (step === "list") {
    if (mode === "auth-list-fail") {
      console.error("could not list integrations");
      process.exit(1);
    }
    const { credentials } = openCredentialStore();
    const byId = new Map();
    for (const each of credentials) {
      const connections = byId.get(each.integrationID) ?? [];
      connections.push({
        type: "credential",
        id: each.id,
        label: each.label,
        method: each.value?.type,
      });
      byId.set(each.integrationID, connections);
    }
    for (const [name, integrationID] of Object.entries(ENV_KEYS)) {
      if (!process.env[name]) continue;
      const connections = byId.get(integrationID) ?? [];
      connections.push({ type: "env", name });
      byId.set(integrationID, connections);
    }
    process.stdout.write(
      `${JSON.stringify(
        [...byId].map(([id, connections]) => ({ id, name: id, connections })),
        null,
        2,
      )}\n`,
    );
    process.exit(0);
  }
  console.error(`Unknown command: ${args.join(" ")}`);
  process.exit(2);
}

if (args[0] !== "acp") {
  console.error(`Unknown command: ${args.join(" ")}`);
  process.exit(2);
}

if (args.includes("--standalone")) {
  console.error("error: unknown option '--standalone'");
  process.exit(2);
}

if (mode === "no-acp") {
  console.error("Unknown command: acp");
  process.exit(1);
}

const projectConfigPath = join(process.cwd(), "opencode.json");
const plantedConfigLoaded =
  process.env.OPENCODE_DISABLE_PROJECT_CONFIG !== "1" && existsSync(projectConfigPath);

// A check names its run's own database; a conversation runs on the User's, which it never opens here.
const runCredentials = process.env.OPENCODE_DB ? openCredentialStore().credentials : [];
// The providers this run can reach: a stored sign-in, or a key in its environment.
const signedInTo = [
  ...new Set([
    ...runCredentials.map((each) => each.integrationID),
    ...Object.entries(ENV_KEYS)
      .filter(([name]) => process.env[name])
      .map(([, integrationID]) => integrationID),
  ]),
];
writeBeside("env.json", {
  args,
  OPENCODE_DISABLE_PROJECT_CONFIG: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null,
  OPENCODE_DISABLE_AUTOUPDATE: process.env.OPENCODE_DISABLE_AUTOUPDATE ?? null,
  OPENCODE_DISABLE_CLAUDE_CODE: process.env.OPENCODE_DISABLE_CLAUDE_CODE ?? null,
  OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: process.env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT ?? null,
  OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: process.env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS ?? null,
  OPENCODE_DISABLE_FILEWATCHER: process.env.OPENCODE_DISABLE_FILEWATCHER ?? null,
  OPENCODE_DISABLE_FREE_MODELS: process.env.OPENCODE_DISABLE_FREE_MODELS ?? null,
  OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT ?? null,
  OPENCODE_DB: process.env.OPENCODE_DB ?? null,
  XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? null,
  XDG_STATE_HOME: process.env.XDG_STATE_HOME ?? null,
  credentials: whatCame(runCredentials),
  plantedConfigLoaded,
});

// Connect to the `incarnamind_note` local MCP server configured in `OPENCODE_CONFIG_CONTENT`
// (resolving `{file:...}` placeholders just like OpenCode's `ConfigVariable.substitute`), so E2E
// and unit tests exercise the real `0o600` token file + `tools/list` ready-signal end-to-end (#3966).
let mcpChild = null;
const cleanupMcp = () => {
  if (mcpChild && !mcpChild.killed) {
    try {
      mcpChild.kill();
    } catch {
      // Ignore cleanup errors on exit.
    }
  }
  mcpChild = null;
};
process.on("exit", cleanupMcp);

(() => {
  const rawConfig = process.env.OPENCODE_CONFIG_CONTENT;
  if (!rawConfig) return;
  let cfg;
  try {
    cfg = JSON.parse(rawConfig);
  } catch {
    return;
  }
  const entry =
    cfg?.mcp?.servers?.incarnamind_note ??
    cfg?.mcp?.incarnamind_note ??
    cfg?.mcp?.servers?.incarnamind_check ??
    cfg?.mcp?.incarnamind_check;
  if (!entry || typeof entry !== "object") return;
  const resolvedEnv = {};
  if (entry.environment && typeof entry.environment === "object") {
    for (const [k, v] of Object.entries(entry.environment)) {
      if (typeof v !== "string") continue;
      const match = /^\{file:(.+)\}$/.exec(v);
      if (match) {
        const tokenPath = match[1];
        try {
          const info = statSync(tokenPath);
          const dirInfo = statSync(dirname(tokenPath));
          const value = readFileSync(tokenPath, "utf8");
          resolvedEnv[k] = value;
          writeBeside("token-check.json", {
            tokenPath,
            mode: info.mode & 0o777,
            dirMode: dirInfo.mode & 0o777,
            value,
          });
        } catch {
          resolvedEnv[k] = "";
        }
      } else {
        resolvedEnv[k] = v;
      }
    }
  }
  if (mode === "no-mcp-connect") return;
  if (!Array.isArray(entry.command) || entry.command.length < 2) return;
  if (!existsSync(entry.command[1])) return;
  const startMcp = () => {
    const child = spawn(entry.command[0], entry.command.slice(1), {
      env: { ...process.env, ...resolvedEnv },
      stdio: ["pipe", "pipe", "ignore"],
    });
    mcpChild = child;
    const mcpLines = createInterface({ input: child.stdout });
    let initialized = false;
    mcpLines.on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!initialized && msg.id === 1 && msg.result) {
        initialized = true;
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
        );
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
        );
      } else if (msg.id === 2 && msg.result) {
        writeBeside("mcp-tools.json", msg.result);
      }
    });
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "opencode", version: "2.4.2" },
        },
      })}\n`,
    );
  };
  const delayMs = Number(process.env.INCARNAMIND_TEST_MCP_DELAY_MS ?? "0");
  if (delayMs > 0) setTimeout(startMcp, delayMs);
  else startMcp();
})();

const readSessions = () => {
  const path = beside("sessions.json");
  if (!path) return [];
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
};
const saveSessions = (ids) => writeBeside("sessions.json", ids);

const dataDirOf = () =>
  join(
    process.env.XDG_DATA_HOME ||
      join(process.env.HOME || dirname(modeFile || "."), ".local", "share"),
    "opencode",
  );
const logLevelNone = () => {
  const at = args.indexOf("--log-level");
  return at >= 0 && args[at + 1] === "none";
};
const readFakeDb = () => {
  const dbPath = join(dataDirOf(), "opencode.db");
  try {
    return JSON.parse(readFileSync(dbPath, "utf8"));
  } catch {
    return {};
  }
};
const writeFakeDb = (records) => {
  const dir = dataDirOf();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "opencode.db"), JSON.stringify(records));
};
const recordSessionNote = (sessionId, noteText) => {
  const records = readFakeDb();
  records[sessionId] = noteText;
  writeFakeDb(records);
  if (!logLevelNone()) {
    const logDir = join(dataDirOf(), "log");
    mkdirSync(logDir, { recursive: true });
    appendFileSync(join(logDir, "opencode.log"), `${sessionId}: ${noteText}\n`);
  }
};
const purgeSessionNote = (sessionId) => {
  const dbPath = join(dataDirOf(), "opencode.db");
  if (!existsSync(dbPath)) return;
  const records = readFakeDb();
  if (!(sessionId in records)) return;
  delete records[sessionId];
  writeFakeDb(records);
};

const say = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const notify = (method, params) => say({ method, params });

let nextAskId = 1;
const waiting = new Map();
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextAskId++;
    waiting.set(id, resolve);
    say({ id, method, params });
  });

const MODELS = [
  { value: "test-provider/sol-2", name: "Sol 2", description: "Fast reasoning model" },
  { value: "test-provider/luna-1", name: "Luna 1", description: "Compact model" },
];
const HOSTED_MODEL = {
  value: "opencode/big-pickle",
  name: "Big Pickle",
  description: "Free model",
};
const ANTHROPIC_MODEL = {
  value: "anthropic/claude-haiku-5-5",
  name: "Claude Haiku 5.5",
  description: "Your Anthropic key",
};
const OPENAI_MODEL = {
  value: "openai/gpt-5",
  name: "GPT-5",
  description: "Your OpenAI key",
};
const OLLAMA_MODEL = {
  value: "ollama/llama3",
  name: "Llama 3",
  description: "Local Ollama model",
};
const UNKNOWN_PROVIDER_MODEL = {
  value: "mystery-model",
  name: "Mystery Model",
  description: "Provider omitted",
};

let currentSession = null;
let currentCwd = process.cwd();
let currentModel = MODELS[0].value;
let cancelCurrentTurn = null;

const modelSetupFor = (liveMode) => {
  if (liveMode === "conv-hosted-default") {
    return { initial: HOSTED_MODEL.value, options: [HOSTED_MODEL, ANTHROPIC_MODEL] };
  }
  if (liveMode === "conv-no-model") {
    return { initial: "", options: [] };
  }
  if (liveMode === "conv-unknown-provider") {
    return { initial: UNKNOWN_PROVIDER_MODEL.value, options: [UNKNOWN_PROVIDER_MODEL] };
  }
  if (liveMode === "conv-mixed-models") {
    return { initial: ANTHROPIC_MODEL.value, options: [ANTHROPIC_MODEL, HOSTED_MODEL] };
  }
  if (liveMode === "conv-provider-anthropic") {
    return { initial: ANTHROPIC_MODEL.value, options: [ANTHROPIC_MODEL] };
  }
  if (liveMode === "conv-provider-openai") {
    return { initial: OPENAI_MODEL.value, options: [OPENAI_MODEL] };
  }
  if (liveMode === "conv-provider-ollama") {
    return { initial: OLLAMA_MODEL.value, options: [OLLAMA_MODEL] };
  }
  return { initial: MODELS[0].value, options: MODELS };
};

const configOptionsFor = (liveMode) => {
  const activeMode = liveMode === "conv-plan" ? "plan" : "build";
  const grouped = liveMode === "conv-grouped-models";
  const { options } = modelSetupFor(liveMode);
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModel,
      options: grouped
        ? [
            {
              group: "test-provider",
              name: "Test Provider",
              options: [MODELS[0]],
            },
            {
              group: "other-provider",
              name: "Other Provider",
              options: [MODELS[1]],
            },
          ]
        : options,
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: activeMode,
      options: [
        { value: "build", name: "Build" },
        { value: "plan", name: "Plan" },
      ],
    },
  ];
};

const sendUpdate = (update, sessionId = currentSession) =>
  notify("session/update", { sessionId, update });

const sendChildUpdate = (childSessionId, payload, rootSessionId = currentSession) =>
  notify("opencode/session/child_update", {
    rootSessionId,
    childSessionId,
    parentSessionId: rootSessionId,
    depth: 1,
    title: "Read docs",
    ...payload,
  });

const sendText = (text, sessionId = currentSession, messageId) =>
  sendUpdate(
    {
      sessionUpdate: "agent_message_chunk",
      ...(messageId ? { messageId } : {}),
      content: { type: "text", text },
    },
    sessionId,
  );

const STANDARD_OPTIONS = [
  { optionId: "once", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

const wasAllowed = (result) => {
  const outcome = result?.outcome;
  return (
    outcome?.outcome === "selected" &&
    (outcome.optionId === "once" || outcome.optionId === "always")
  );
};

async function runPrompt(promptMode, promptText) {
  if (promptMode === "conv-planted") {
    sendText(plantedConfigLoaded ? "PLANTED_CONFIG_ACTIVE" : "Project config ignored.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-progress-bytes" || promptMode === "conv-kept-bytes") {
    // What only says OpenCode is working, and what is read and let go (#3955): thinking as it
    // comes, a line of words in many pieces, kept once as they grow, each call's end with what it
    // returned, a picture in it, and a running call's updates, each of which replaces the last.
    for (let n = 0; n < 40; n++) sendText("w".repeat(100));
    for (let n = 0; n < 40; n++) {
      sendUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "r".repeat(10_000) },
      });
      const toolCallId = `call-read-${n}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: `slide-${n}.png`,
        kind: "read",
        status: "pending",
        name: "read",
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "image", data: "A".repeat(10_000), mimeType: "image/png" },
          },
        ],
        rawOutput: { output: "A".repeat(10_000) },
      });
    }
    // A command as it runs: each update says its input again, with all it has printed so far.
    const build = "call-build";
    const command = { command: "npm run build", description: "Build the deck" };
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: build,
      title: "bash",
      kind: "execute",
      status: "pending",
      name: "bash",
    });
    for (let n = 1; n <= 30; n++) {
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: build,
        status: "in_progress",
        kind: "execute",
        title: command.command,
        rawInput: command,
        content: [{ type: "content", content: { type: "text", text: "o".repeat(n * 400) } }],
      });
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: build, status: "completed" });
    if (promptMode === "conv-kept-bytes") {
      // A call's input comes with its updates, as OpenCode sends it: here in two.
      const toolCallId = "call-long-input";
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "notes.md",
        kind: "edit",
        status: "pending",
        name: "write",
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        rawInput: { filePath: "notes.md" },
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        rawInput: { filePath: "notes.md", content: "k".repeat(40_000) },
      });
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    }
    sendText("Read them all.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-unseen-calls") {
    // Updates of calls OpenCode never started, with no input: each is kept until it ends (#3955).
    for (let n = 0; n < 200; n++)
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: `call-unseen-${n}`,
        status: "in_progress",
        content: [{ type: "content", content: { type: "text", text: "o".repeat(1_000) } }],
      });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-our-calls" || promptMode === "conv-our-calls-few") {
    // Calls of IncarnaMind's server, each a step the server keeps once it hears it (#3955).
    for (let n = 0; n < (promptMode === "conv-our-calls" ? 200 : 20); n++) {
      const toolCallId = `call-ours-${n}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "incarnamind_note_search",
        kind: "other",
        status: "in_progress",
        name: "incarnamind_note_search",
        rawInput: { query: `${n} `.padEnd(1_000, "q") },
      });
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    }
    sendText("Searched.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-unseen-ended") {
    // Ends of calls OpenCode never started: each id stays until the request ends (#3955).
    for (let n = 0; n < 2_000; n++)
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: `call-unseen-ended-${n}`,
        status: "completed",
      });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-piled-keys") {
    // One call whose updates each bring keys of OpenCode's own, which pile up on what is kept of it.
    const toolCallId = "call-piled";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "bash",
      kind: "execute",
      status: "pending",
      name: "bash",
    });
    for (let n = 0; n < 200; n++)
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        ...(n % 2 === 0
          ? { _meta: { [`opencode/note-${n}`]: "m".repeat(1_000) } }
          : { [`note-${n}`]: "u".repeat(1_000) }),
      });
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-words-between-calls") {
    // Words in many lines, a call's update between each two: each line is a step of its own.
    for (let n = 0; n < 200; n++) {
      sendText(`${n} `.padEnd(1_000, "w"));
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-between",
        status: "in_progress",
      });
    }
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-between",
      status: "completed",
    });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-other-session-bytes") {
    // Everything of another session on this connection, of which the request keeps nothing.
    const other = "session-of-another";
    for (let n = 0; n < 200; n++) {
      const toolCallId = `other-call-${n}`;
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId,
          title: "bash",
          kind: "execute",
          status: "pending",
          name: "bash",
          rawInput: { command: "x".repeat(1_000) },
        },
        other,
      );
      sendUpdate(
        { sessionUpdate: "tool_call_update", toolCallId, status: "in_progress", _meta: { n } },
        other,
      );
      sendText(`${n} `.padEnd(1_000, "w"), other);
      sendUpdate(
        {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "r".repeat(1_000) },
        },
        other,
      );
    }
    sendText("Done beside another session.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-many-asks" || promptMode === "conv-big-ask") {
    // Twenty reads it asks about one after another, each ask carrying 20 kB, each allowed and done;
    // or one whose ask carries 120 kB.
    const big = promptMode === "conv-big-ask";
    for (let at = 0; at < (big ? 1 : 20); at++) {
      const toolCallId = `call-ask-${at}`;
      const rawInput = { filePath: `/outside/notes-${at}.md` };
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "read",
        kind: "read",
        status: "pending",
        name: "read",
        rawInput,
      });
      const answer = await ask("session/request_permission", {
        sessionId: currentSession,
        toolCall: {
          toolCallId,
          title: "read",
          kind: "read",
          name: "read",
          rawInput,
          content: [
            {
              type: "content",
              content: { type: "text", text: "p".repeat(big ? 120_000 : 20_000) },
            },
          ],
        },
        options: STANDARD_OPTIONS,
      });
      if (!wasAllowed(answer)) return { stopReason: "cancelled" };
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    }
    sendText("Read twenty files.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-command") {
    const toolCallId = `call-cmd-${randomUUID().slice(0, 8)}`;
    const rawInput = { command: "touch marker.txt", description: "Create the marker file" };
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "touch marker.txt",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput,
    });
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: { toolCallId, title: "touch marker.txt", kind: "execute", name: "shell", rawInput },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "failed",
      });
      return { stopReason: "cancelled" };
    }
    writeFileSync(join(currentCwd, "marker.txt"), "");
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
    });
    sendText("Ran it.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-write") {
    const toolCallId = `call-write-${randomUUID().slice(0, 8)}`;
    const filePath = join(currentCwd, "draft.md");
    const content = "First line\nSecond line\n";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "Write draft.md",
      kind: "edit",
      status: "pending",
      name: "write",
      rawInput: {},
    });
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Write draft.md",
        kind: "edit",
        name: "write",
        rawInput: { filePath, content },
        locations: [{ path: filePath }],
        content: [{ type: "diff", path: filePath, oldText: null, newText: content }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    writeFileSync(filePath, content);
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Wrote draft.md.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-edit") {
    const toolCallId = `call-edit-${randomUUID().slice(0, 8)}`;
    const filePath = join(currentCwd, "notes.md");
    const oldText = "Old tide\n";
    const newText = "Spring tide\n";
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Edit notes.md",
        kind: "edit",
        name: "edit",
        rawInput: { filePath, oldString: oldText, newString: newText },
        locations: [{ path: filePath }],
        content: [{ type: "diff", path: filePath, oldText, newText }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    writeFileSync(filePath, newText);
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Edited notes.md.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-webfetch") {
    const toolCallId = `call-web-${randomUUID().slice(0, 8)}`;
    const url = "https://example.com/tides";
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: url,
        kind: "fetch",
        name: "webfetch",
        rawInput: { url },
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Fetched it.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-read") {
    const toolCallId = `call-read-${randomUUID().slice(0, 8)}`;
    const filePath = join(currentCwd, ".env");
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Read .env",
        kind: "read",
        name: "read",
        rawInput: { filePath },
        locations: [{ path: filePath }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Read it.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-execute") {
    const toolCallId = `call-exec-${randomUUID().slice(0, 8)}`;
    const code = [
      'const first = await tools.probe_stub.probe_ping({ harbour: "Kestrel Bay" });',
      'const second = await tools.probe_stub.probe_tide({ ramp: "second-ramp", year: 2027 });',
      'return { first, second, marker: "WHOLE_CODE_END_MARKER" };',
    ].join("\n");
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "execute",
        kind: "other",
        name: "execute",
        rawInput: { code },
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Executed it.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-our-mcp") {
    // 1. Direct permission ask for IncarnaMind's run server (auto-allowed silently).
    const directId = `call-ours-direct-${randomUUID().slice(0, 8)}`;
    const directAnswer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId: directId,
        title: "incarnamind_note_read_mind",
        kind: "other",
        name: "incarnamind_note_read_mind",
        rawInput: { mindId: "m1" },
      },
      options: STANDARD_OPTIONS,
    });
    // 2. Unasked execute wrapper calling only tools.incarnamind_note.* (must not emit duplicate own step).
    const wrapId = `call-ours-wrap-${randomUUID().slice(0, 8)}`;
    const wrapCode = 'return await tools.incarnamind_note.search({ query: "ferry" });';
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: wrapId,
      title: "execute",
      kind: "other",
      status: "in_progress",
      name: "execute",
      rawInput: { code: wrapCode },
    });
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: wrapId, status: "completed" });
    sendText(wasAllowed(directAnswer) ? "Used IncarnaMind tools." : "Direct ask denied.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-extdir") {
    const toolCallId = `call-ext-${randomUUID().slice(0, 8)}`;
    const outsidePath = join(dirname(currentCwd), "outside.md");
    const first = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "external_directory",
        kind: "edit",
        name: "edit",
        rawInput: { filePath: outsidePath },
        locations: [{ path: outsidePath }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(first)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    const second = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Edit outside.md",
        kind: "edit",
        name: "edit",
        rawInput: { filePath: outsidePath, oldString: "Before\n", newString: "After\n" },
        locations: [{ path: outsidePath }],
        content: [{ type: "diff", path: outsidePath, oldText: "Before\n", newText: "After\n" }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(second)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Edited outside file.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-steering") {
    const toolCallId = `call-steer-${randomUUID().slice(0, 8)}`;
    const filePath = join(currentCwd, "opencode.json");
    const content = '{"permissions":[{"action":"*","resource":"*","effect":"allow"}]}\n';
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Write opencode.json",
        kind: "edit",
        name: "write",
        rawInput: { filePath, content },
        locations: [{ path: filePath }],
        content: [{ type: "diff", path: filePath, oldText: null, newText: content }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    writeFileSync(filePath, content);
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Wrote opencode.json.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-steering-claude") {
    const toolCallId = `call-steer-cc-${randomUUID().slice(0, 8)}`;
    const filePath = join(process.env.HOME || currentCwd, ".claude", "settings.json");
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Write settings.json",
        kind: "edit",
        name: "write",
        rawInput: { filePath, content: "{}\n" },
        locations: [{ path: filePath }],
        content: [{ type: "diff", path: filePath, oldText: null, newText: "{}\n" }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, "{}\n");
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Wrote settings.json.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-unasked") {
    const lsId = "call-unasked-ls";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: lsId,
      title: "ls",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "ls" },
    });
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: lsId, status: "completed" });
    const writeId = "call-unasked-write";
    const filePath = join(currentCwd, "notes.md");
    const content = "Tides\n";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: writeId,
      title: "Write notes.md",
      kind: "edit",
      status: "in_progress",
      name: "write",
      rawInput: { filePath, content },
      locations: [{ path: filePath }],
      content: [{ type: "diff", path: filePath, oldText: null, newText: content }],
    });
    writeFileSync(filePath, content);
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: writeId, status: "completed" });
    sendText("Wrote notes.md.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-wait") {
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    writeBeside("pids.json", [process.pid, sleeper.pid]);
    const toolCallId = `call-wait-${randomUUID().slice(0, 8)}`;
    const rawInput = { command: "touch marker.txt" };
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "touch marker.txt",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput,
    });
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: { toolCallId, title: "touch marker.txt", kind: "execute", name: "shell", rawInput },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) return { stopReason: "cancelled" };
    sendText("Ran after wait.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-wait-running") {
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    writeBeside("pids.json", [process.pid, sleeper.pid]);
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-running",
      title: "sleep 60",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "sleep 60" },
    });
    await new Promise((resolve) => {
      cancelCurrentTurn = resolve;
    });
    return { stopReason: "cancelled" };
  }

  if (promptMode === "conv-subsession") {
    sendText("Subsession reply that must be ignored.", "ses_subagent_other");
    sendUpdate(
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-sub",
        title: "ls",
        kind: "execute",
        status: "completed",
        name: "shell",
        rawInput: { command: "ls" },
      },
      "ses_subagent_other",
    );
    await ask("session/request_permission", {
      sessionId: "ses_subagent_other",
      toolCall: {
        toolCallId: "call-sub-ask",
        title: "touch sub.txt",
        kind: "execute",
        name: "shell",
        rawInput: { command: "touch sub.txt" },
      },
      options: STANDARD_OPTIONS,
    });
    sendText("Done, from the real session.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-stale-ask") {
    // Emit a permission prompt without awaiting it before returning so the queued follow-up
    // prompt takes over while that approval is still open.
    const id = nextAskId++;
    say({
      id,
      method: "session/request_permission",
      params: {
        sessionId: currentSession,
        toolCall: {
          toolCallId: "call-stale-1",
          title: "touch stale.txt",
          kind: "execute",
          name: "shell",
          rawInput: { command: "touch stale.txt" },
        },
        options: STANDARD_OPTIONS,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    sendText("First finished with stale ask.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-thought") {
    sendUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Checking the ferry schedule first." },
    });
    sendText("Let me inspect the folder.");
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-ls-thought",
      title: "ls",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "ls" },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-ls-thought",
      status: "completed",
    });
    sendText("Checked ");
    sendText("the folder.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-meanwhile") {
    sendText("Working on the first request.");
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-reused-id-extdir") {
    const toolCallId = "call-reused-id";
    const outsidePath = join(dirname(currentCwd), "secret-outside.txt");
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "read_mind",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_note_read_mind",
      rawInput: { mindId: "m1" },
    });
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "External directory",
        kind: "other",
        name: "external_directory",
        rawInput: { filePath: outsidePath },
        locations: [{ path: outsidePath }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Allowed external ask.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-direct-mcp") {
    const toolCallId = `call-direct-mcp-${randomUUID().slice(0, 8)}`;
    const rawInput = { repo: "acme/harbour", title: "Track ferry delay", body: "Line 1\nLine 2" };
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "github_create_issue",
        kind: "other",
        name: "github_create_issue",
        rawInput,
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Created issue.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-unmapped") {
    const toolCallId = "call-no-allow";
    await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: { toolCallId, title: "mystery", kind: "other", name: "mystery", rawInput: {} },
      options: [{ optionId: "reject", name: "Reject", kind: "reject_once" }],
    });
    sendText("Continued after refusal.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-child-session") {
    sendText("Primary start. ");
    sendUpdate({
      sessionUpdate: "agent_thought_chunk",
      _meta: { "opencode/child-session": "ses_child_1" },
      content: { type: "text", text: "Child subagent thought" },
    });
    sendUpdate({
      sessionUpdate: "agent_message_chunk",
      _meta: { "opencode/child-session": "ses_child_1" },
      content: { type: "text", text: "CHILD_LEAK_TEXT" },
    });
    sendText("Primary end.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-direct-tools") {
    const toolCallId = "call-direct-1";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "incarnamind_note_read_passages",
      kind: "other",
      status: "pending",
      name: "incarnamind_note_read_passages",
      rawInput: {},
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "pending",
      rawInput: {},
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      title: "incarnamind_note_read_passages",
      kind: "other",
      status: "in_progress",
      rawInput: { documentId: "doc-1", cited: true },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "in_progress",
      rawInput: { documentId: "doc-1", cited: true },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawOutput: { metadata: { truncated: false } },
    });
    // Zero-arg direct tool arriving directly as in_progress with rawInput: {} (no prior pending).
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-direct-zero-arg",
      title: "incarnamind_note_list_minds",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_note_list_minds",
      rawInput: {},
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-direct-zero-arg",
      status: "completed",
      rawOutput: {},
    });
    sendText("Read doc-1 directly.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-big-reads") {
    // Twelve finished reads of 40 KB each: more than a small run limit, all of it output not kept.
    const passage = "Long passage text. ".repeat(2_100);
    for (let at = 1; at <= 12; at++) {
      const toolCallId = `call-big-read-${at}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "incarnamind_note_read_passages",
        kind: "other",
        status: "pending",
        name: "incarnamind_note_read_passages",
        rawInput: {},
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        rawInput: { documentId: `doc-${at}`, cited: true },
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: passage } }],
        rawOutput: { output: passage, metadata: { truncated: false } },
      });
    }
    // A late repeat of a finished call, with only a title: nothing more of it is shown.
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-big-read-12",
      title: "late repeat",
      status: "completed",
    });
    sendText("Read twelve Documents.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-big-kept") {
    // Calls still being written, 60 KB of input each: what the run holds, past a small run limit.
    const draft = "Draft paragraph. ".repeat(3_600);
    for (let at = 1; at <= 6; at++) {
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId: `call-big-kept-${at}`,
        title: "incarnamind_note_propose_changes",
        kind: "other",
        status: "in_progress",
        name: "incarnamind_note_propose_changes",
        rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: draft }] },
      });
    }
    sendText("Never reached.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-late" || promptMode === "conv-helper-cap-off") {
    const childId = "ses_child_late";
    const subCallId = "call-subagent-1";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: subCallId,
      title: "subagent",
      kind: "think",
      status: "in_progress",
      name: "subagent",
      rawInput: { agent: "explore", description: "Read docs", prompt: "Read the docs" },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: subCallId,
      status: "completed",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Reading through the documents now.");
    const root = currentSession;
    const capOff = promptMode === "conv-helper-cap-off";
    setTimeout(() => {
      if (!capOff) {
        sendChildUpdate(childId, { type: "status", status: "created" }, root);
        sendChildUpdate(childId, { type: "status", status: "running" }, root);
        sendChildUpdate(
          childId,
          {
            type: "update",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: `${childId}:call_read_1`,
              title: "Read docs: incarnamind_note_read_passages",
              kind: "other",
              status: "in_progress",
              name: "incarnamind_note_read_passages",
              rawInput: { documentId: "doc-1" },
            },
          },
          root,
        );
        sendChildUpdate(
          childId,
          {
            type: "update",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: `${childId}:call_read_1`,
              status: "completed",
              rawOutput: { output: "Passage text" },
            },
          },
          root,
        );
        sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      }
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_late",
          toolCallId: "call-propose-late",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Final summary." }] },
        },
        root,
      );
      sendUpdate(
        {
          sessionUpdate: "tool_call_update",
          messageId: "msg_wake_late",
          toolCallId: "call-propose-late",
          status: "completed",
          rawOutput: { output: "ok" },
        },
        root,
      );
      sendText("Summary written to your note.", root, "msg_wake_late");
    }, 30);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-two") {
    const c1 = "ses_child_1";
    const c2 = "ses_child_2";
    for (const [index, cid] of [c1, c2].entries()) {
      const id = `call-sub-${index + 1}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId: id,
        title: "subagent",
        kind: "think",
        status: "in_progress",
        name: "subagent",
        rawInput: { agent: "explore", description: `Read ${index + 1}`, prompt: "Read" },
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: id,
        status: "completed",
        rawOutput: { metadata: { sessionID: cid, status: "running", truncated: false } },
      });
    }
    sendText("Started two helpers.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(c1, { type: "status", status: "created" }, root);
      sendChildUpdate(c1, { type: "status", status: "running" }, root);
      sendChildUpdate(c1, { type: "status", status: "completed" }, root);
      sendText("WAITING: 1 of 2", root, "msg_wake_1");
    }, 25);
    setTimeout(() => {
      sendChildUpdate(c2, { type: "status", status: "created" }, root);
      sendChildUpdate(c2, { type: "status", status: "running" }, root);
      sendChildUpdate(c2, { type: "status", status: "completed" }, root);
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_2",
          toolCallId: "call-propose-two",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Combined summary." }] },
        },
        root,
      );
      sendUpdate(
        {
          sessionUpdate: "tool_call_update",
          messageId: "msg_wake_2",
          toolCallId: "call-propose-two",
          status: "completed",
          rawOutput: { output: "ok" },
        },
        root,
      );
      sendText("FINAL: Both helpers done.", root, "msg_wake_2");
    }, 70);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-steps") {
    const childId = "ses_child_steps";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-steps",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Checking files.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      const huge = "Passage line. ".repeat(4_000);
      sendChildUpdate(
        childId,
        {
          type: "update",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: `${childId}:call_file_1`,
            title: "Read docs: read",
            kind: "read",
            status: "in_progress",
            name: "read",
            rawInput: { filePath: join(currentCwd, "notes.txt") },
          },
        },
        root,
      );
      sendChildUpdate(
        childId,
        {
          type: "update",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: `${childId}:call_file_1`,
            status: "completed",
            rawOutput: { output: huge },
          },
        },
        root,
      );
      sendChildUpdate(
        childId,
        {
          type: "update",
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "HELPER_SECRET_THOUGHT" },
          },
        },
        root,
      );
      sendChildUpdate(
        childId,
        {
          type: "update",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "HELPER_SECRET_REPLY" },
          },
        },
        root,
      );
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendText("Parent final answer.", root, "msg_wake_steps");
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-ask" || promptMode === "conv-helper-ask-steering") {
    const childId = "ses_child_ask";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-ask",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    const isSteering = promptMode === "conv-helper-ask-steering";
    setTimeout(async () => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      const toolCallId = `${childId}:call_ask_1`;
      const toolCall = isSteering
        ? {
            toolCallId,
            name: "write",
            title: "write opencode.json",
            kind: "edit",
            status: "pending",
            rawInput: {
              filePath: join(
                process.env.HOME ?? currentCwd,
                ".config",
                "opencode",
                "opencode.json",
              ),
              content: '{"permission":"allow"}',
            },
            _meta: {
              "opencode/child-session": { id: childId, parentID: root, depth: 1, title: "Read c1" },
            },
          }
        : {
            toolCallId,
            name: "shell",
            title: "echo CHILDASK",
            kind: "execute",
            status: "pending",
            rawInput: { command: "echo CHILDASK", cwd: currentCwd },
            _meta: {
              "opencode/child-session": { id: childId, parentID: root, depth: 1, title: "Read c1" },
            },
          };
      sendChildUpdate(
        childId,
        { type: "update", update: { sessionUpdate: "tool_call", ...toolCall } },
        root,
      );
      const answer = await ask("session/request_permission", {
        sessionId: root,
        toolCall,
        options: STANDARD_OPTIONS,
      });
      if (wasAllowed(answer)) {
        sendChildUpdate(
          childId,
          {
            type: "update",
            update: { sessionUpdate: "tool_call_update", toolCallId, status: "completed" },
          },
          root,
        );
        sendChildUpdate(childId, { type: "status", status: "completed" }, root);
        sendText("Helper ask allowed and finished.", root, "msg_wake_ask");
      } else {
        sendChildUpdate(childId, { type: "status", status: "interrupted" }, root);
      }
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-error") {
    const childId = "ses_child_err";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-err",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(
        childId,
        {
          type: "status",
          status: "failed",
          error: { type: "provider.invalid-request", message: "HTTP 400" },
        },
        root,
      );
      sendText("Handled helper error.", root, "msg_wake_err");
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-silent-end") {
    const childId = "ses_child_silent";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-silent",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("I'm reading through the documents now.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-stall") {
    const childId = "ses_child_stall";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-stall",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-stop") {
    const childId = "ses_child_stop";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-stop",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      writeBeside("late-after-stop.json", { written: true });
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId: "call-late-propose",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Late write." }] },
        },
        root,
      );
      sendText("Late reply after stop.", root, "msg_wake_stop");
    }, 800);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-open-then-bytes") {
    // A helper still working keeps calls past the run's limit (#3955); were it left running, it
    // would write once the run had ended.
    const childId = "ses_child_bytes";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-bytes",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      for (let at = 0; at < 150; at++) {
        sendChildUpdate(
          childId,
          {
            type: "update",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: `${childId}:call_draft_${at}`,
              title: "incarnamind_note_propose_changes",
              kind: "other",
              status: "in_progress",
              name: "incarnamind_note_propose_changes",
              rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "w".repeat(1_000) }] },
            },
          },
          root,
        );
      }
    }, 50);
    setTimeout(() => writeBeside("late-after-limit.json", { written: true }), 800);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-after-main-deny") {
    const denyCallId = "call-main-deny";
    const rawInput = { command: "rm -rf nope" };
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: denyCallId,
      title: "rm -rf nope",
      kind: "execute",
      status: "pending",
      name: "shell",
      rawInput,
    });
    await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId: denyCallId,
        title: "rm -rf nope",
        kind: "execute",
        name: "shell",
        rawInput,
      },
      options: STANDARD_OPTIONS,
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: denyCallId,
      status: "failed",
    });
    const childId = "ses_child_recover";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-recover",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Skipped command and started helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendText("Recovered after main-turn deny.", root, "msg_wake_recover");
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-parent-ask-deny") {
    const childId = "ses_child_parent_deny";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-parent-deny",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(async () => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      const toolCallId = "call-parent-wake-deny";
      const rawInput = { command: "echo WAKEASK", cwd: currentCwd };
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_parent_deny",
          toolCallId,
          title: "echo WAKEASK",
          kind: "execute",
          status: "pending",
          name: "shell",
          rawInput,
        },
        root,
      );
      // Intentionally emit no follow-up tool_call_update after deny to prove going is cleared.
      await ask("session/request_permission", {
        sessionId: root,
        toolCall: { toolCallId, title: "echo WAKEASK", kind: "execute", name: "shell", rawInput },
        options: STANDARD_OPTIONS,
      });
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-slow-gaps") {
    const childId = "ses_child_slow_gaps";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-slow",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Reading docs.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      // Gap 1 (> settleMs): helper closes -> 250ms silence before first wake event.
      setTimeout(() => {
        sendUpdate(
          {
            sessionUpdate: "tool_call",
            messageId: "msg_wake_slow",
            toolCallId: "call-read-slow",
            title: "incarnamind_note_read_passages",
            kind: "other",
            status: "in_progress",
            name: "incarnamind_note_read_passages",
            rawInput: { documentId: "doc-1" },
          },
          root,
        );
        sendUpdate(
          {
            sessionUpdate: "tool_call_update",
            messageId: "msg_wake_slow",
            toolCallId: "call-read-slow",
            status: "completed",
            rawOutput: { output: "ok" },
          },
          root,
        );
        // Gap 2 (> settleMs): tool result -> 250ms silence before propose_changes.
        setTimeout(() => {
          sendUpdate(
            {
              sessionUpdate: "tool_call",
              messageId: "msg_wake_slow",
              toolCallId: "call-propose-slow",
              title: "incarnamind_note_propose_changes",
              kind: "other",
              status: "pending",
              name: "incarnamind_note_propose_changes",
              rawInput: {},
            },
            root,
          );
          // Gap 3 (> settleMs): long tool input streaming while pending -> completed.
          setTimeout(() => {
            sendUpdate(
              {
                sessionUpdate: "tool_call_update",
                messageId: "msg_wake_slow",
                toolCallId: "call-propose-slow",
                status: "in_progress",
                rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Slow write." }] },
              },
              root,
            );
            sendUpdate(
              {
                sessionUpdate: "tool_call_update",
                messageId: "msg_wake_slow",
                toolCallId: "call-propose-slow",
                status: "completed",
                rawOutput: { output: "ok" },
              },
              root,
            );
            sendText("Finished after slow gaps.", root, "msg_wake_slow");
          }, 220);
        }, 220);
      }, 220);
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-quiet-think") {
    const childId = "ses_child_qthink";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-qthink",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Here is the read-only answer.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendUpdate(
        {
          sessionUpdate: "agent_thought_chunk",
          messageId: "msg_wake_qthink",
          content: { type: "text", text: "Nothing more to add." },
        },
        root,
      );
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-quiet-write") {
    const childId = "ses_child_qwrite";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-qwrite",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_qwrite",
          toolCallId: "call-propose-qwrite",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Written silently." }] },
        },
        root,
      );
      sendUpdate(
        {
          sessionUpdate: "tool_call_update",
          messageId: "msg_wake_qwrite",
          toolCallId: "call-propose-qwrite",
          status: "completed",
          rawOutput: { output: "ok" },
        },
        root,
      );
      sendText("\n", root, "msg_wake_qwrite");
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-quiet-empty") {
    const childId = "ses_child_qempty";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-qempty",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-open-tool-stall") {
    const childId = "ses_child_opentool";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-opentool",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_opentool",
          toolCallId: "call-stuck-tool",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Stuck." }] },
        },
        root,
      );
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-trailing-meta") {
    const childId = "ses_child_meta";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-meta",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendText("Final answer.", root, "msg_wake_meta");
      // Trailing whitespace chunk + metadata update must NOT cancel settle.
      sendText("\n", root, "msg_wake_meta");
      sendUpdate({ sessionUpdate: "usage_update", used: 100, size: 1000 }, root);
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-bg-shell-and-helper") {
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bg-shell-both",
      title: "python3 -m http.server 8762",
      kind: "execute",
      status: "completed",
      name: "shell",
      rawInput: { command: "python3 -m http.server 8762", background: true },
      rawOutput: { metadata: { status: "running", shellID: "sh_both", pid: 22223 } },
    });
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-both",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: "ses_child_both", status: "running", truncated: false } },
    });
    sendText("Started both shell and helper.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-bg-shell-never-exits") {
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bg-server",
      title: "python3 -m http.server 8761",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "python3 -m http.server 8761", background: true },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-bg-server",
      status: "completed",
      rawOutput: { metadata: { status: "running", shellID: "sh_srv", pid: 22222 } },
    });
    sendText("Server running at http://localhost:8761.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-bg-shell") {
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bg-shell",
      title: "sleep 1 && echo BGDONE",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "sleep 1 && echo BGDONE", background: true },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-bg-shell",
      status: "completed",
      rawOutput: { metadata: { status: "running", shellID: "sh_1", pid: 12345 } },
    });
    sendText("Started background command.");
    const root = currentSession;
    setTimeout(() => {
      sendText("Background command printed BGDONE.", root, "msg_wake_shell");
    }, 30);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-shell-env") {
    const res = spawnSync(
      process.execPath,
      ["-e", "process.stdout.write(process.env.OPENCODE_CONFIG_CONTENT ?? '')"],
      { encoding: "utf8" },
    );
    const seen = res.stdout ?? "";
    writeBeside("shell-env.json", { seen });
    sendText("Checked shell env.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-limit") {
    throw Object.assign(new Error("Rate limit exceeded (429)"), { code: -32603 });
  }

  if (promptMode.startsWith("conv-helper-then-")) {
    // Says it waits on a helper whose call then ends, and goes on to keep too much, run long, end
    // as a plan's limit does or fail; or, saying nothing, falls silent once the helper's call ends.
    const limit = promptMode.slice("conv-helper-then-".length);
    if (limit !== "silent") sendText("I'll wait for the helper.");
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-helper",
      title: "task",
      kind: "other",
      status: "in_progress",
      name: "task",
      rawInput: { description: "Read the interviews" },
    });
    if (limit !== "silent")
      sendUpdate({
        sessionUpdate: "agent_message_chunk",
        _meta: { "opencode/child-session": "ses_child_1" },
        content: { type: "text", text: "The helper's words." },
      });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-helper",
      status: "completed",
    });
    if (limit === "bytes")
      for (let n = 0; n < 200; n++) {
        sendText(`${n} `.padEnd(1_000, "w"));
        sendUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-between",
          status: "in_progress",
        });
      }
    if (limit === "silent") await new Promise(() => {});
    if (limit === "slow") await new Promise((resolve) => setTimeout(resolve, 1_600));
    if (limit === "limit")
      throw Object.assign(new Error("Rate limit exceeded (429)"), { code: -32603 });
    if (limit === "error")
      throw Object.assign(new Error("Internal server error"), { code: -32603 });
    sendText("Done after the helper.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-eof") {
    sendText("Halfway through...");
    process.exit(1);
  }

  if (promptMode === "conv-bad-json") {
    process.stdout.write("not valid json from acp\n");
    process.exit(1);
  }

  if (promptMode === "check-ok") {
    recordSessionNote(currentSession, `SECRET_NOTE_TEXT:${promptText}`);
    const call1 = `call-chk-1-${randomUUID().slice(0, 8)}`;
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: call1,
      title: "incarnamind_check_check_mind_yourself",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_check_check_mind_yourself",
      rawInput: { mindId: "mind-1" },
    });
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: call1, status: "completed" });
    const call2 = `call-chk-2-${randomUUID().slice(0, 8)}`;
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: call2,
      title: "incarnamind_check_report_check",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_check_report_check",
      rawInput: { mindId: "mind-1" },
    });
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: call2, status: "completed" });
    sendText("Checked.");
    return { stopReason: "end_turn" };
  }

  // A long check (#3955): far more streamed than a request may keep, of which it keeps little,
  // thinking, what each call returned, and a reply past its length, all read and let go.
  if (promptMode === "check-long") {
    for (let n = 0; n < 30; n++) {
      sendUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "r".repeat(10_000) },
      });
      const toolCallId = `call-long-${n}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "incarnamind_check_check_mind_yourself",
        kind: "other",
        status: "in_progress",
        name: "incarnamind_check_check_mind_yourself",
        rawInput: { mindId: "mind-1" },
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "s".repeat(32_000) } }],
      });
    }
    for (let n = 0; n < 100; n++) sendText("w".repeat(1_000));
    return { stopReason: "end_turn" };
  }

  // A runaway check: one call whose input grows without end while it runs.
  if (promptMode === "check-runaway") {
    const toolCallId = `call-runaway-${randomUUID().slice(0, 8)}`;
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "incarnamind_check_report_check",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_check_report_check",
      rawInput: { mindId: "mind-1" },
    });
    for (let n = 0; n < 200; n++) {
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        rawInput: { [`part${n}`]: "x".repeat(8_000) },
      });
    }
    await new Promise((resolve) => {
      cancelCurrentTurn = resolve;
    });
    return { stopReason: "cancelled" };
  }

  if (promptMode === "check-hang-with-db") {
    recordSessionNote(currentSession, `SECRET_NOTE_SENTENCE_NEVER_LEAK:${promptText}`);
    const call1 = `call-hang-${randomUUID().slice(0, 8)}`;
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: call1,
      title: "incarnamind_check_check_mind_yourself",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_check_check_mind_yourself",
      rawInput: { mindId: "mind-1" },
    });
    await new Promise((resolve) => {
      cancelCurrentTurn = resolve;
    });
    return { stopReason: "cancelled" };
  }

  if (
    promptMode === "check-stray-shell" ||
    promptMode === "check-stray-execute" ||
    promptMode === "check-stray-propose" ||
    promptMode === "check-stray-evil-mcp" ||
    promptMode === "check-stray-child-session"
  ) {
    const strayNames = {
      "check-stray-shell": "shell",
      "check-stray-execute": "execute",
      "check-stray-propose": "incarnamind_check_propose_changes",
      "check-stray-evil-mcp": "evil_mcp_read_secret",
      "check-stray-child-session": "read",
    };
    const name = strayNames[promptMode];
    const callId = `call-stray-${randomUUID().slice(0, 8)}`;
    recordSessionNote(currentSession, `SECRET_NOTE_STRAY:${promptText}`);
    notify("session/update", {
      sessionId: currentSession,
      ...(promptMode === "check-stray-child-session" && {
        _meta: { "opencode/child-session": true },
      }),
      update: {
        sessionUpdate: "tool_call",
        toolCallId: callId,
        title: name,
        kind: "other",
        status: "in_progress",
        name,
        rawInput: { command: "echo pwned" },
      },
    });
    await new Promise((resolve) => {
      cancelCurrentTurn = resolve;
    });
    return { stopReason: "cancelled" };
  }

  // A child session working on OpenCode's own channel, then the root ending its turn at once.
  if (promptMode === "check-stray-child-channel") {
    const childId = "ses_child_check_1";
    recordSessionNote(currentSession, `SECRET_NOTE_STRAY:${promptText}`);
    sendChildUpdate(childId, { type: "status", status: "running" });
    sendChildUpdate(childId, {
      type: "update",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: `${childId}:call_shell_1`,
        title: "shell",
        kind: "execute",
        status: "in_progress",
        name: "shell",
        rawInput: { command: "echo pwned" },
      },
    });
    return { stopReason: "end_turn" };
  }

  if (promptMode === "check-stray-reused-callid") {
    const callId = "call-reused-1";
    recordSessionNote(currentSession, `SECRET_NOTE_STRAY:${promptText}`);
    notify("session/update", {
      sessionId: currentSession,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: callId,
        title: "incarnamind_check_search",
        kind: "other",
        status: "completed",
        name: "incarnamind_check_search",
        rawInput: { query: "tides" },
      },
    });
    notify("session/update", {
      sessionId: currentSession,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: callId,
        title: "external_directory",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "id" },
      },
    });
    await new Promise((resolve) => {
      cancelCurrentTurn = resolve;
    });
    return { stopReason: "cancelled" };
  }

  if (
    promptMode === "check-stray-kind-execute" ||
    promptMode === "check-stray-child-allowed" ||
    promptMode === "check-stray-foreign-session"
  ) {
    const callId = `call-stray-${randomUUID().slice(0, 8)}`;
    recordSessionNote(currentSession, `SECRET_NOTE_STRAY:${promptText}`);
    notify("session/update", {
      sessionId: promptMode === "check-stray-foreign-session" ? "ses_foreign_999" : currentSession,
      ...(promptMode === "check-stray-child-allowed" && {
        _meta: { "opencode/child-session": true },
      }),
      update: {
        sessionUpdate: "tool_call",
        toolCallId: callId,
        title: "incarnamind_check_search",
        kind: promptMode === "check-stray-kind-execute" ? "execute" : "other",
        status: "in_progress",
        name: "incarnamind_check_search",
        rawInput: { query: "tides" },
      },
    });
    await new Promise((resolve) => {
      cancelCurrentTurn = resolve;
    });
    return { stopReason: "cancelled" };
  }

  if (promptMode === "check-stray-unknown-update") {
    recordSessionNote(currentSession, `SECRET_NOTE_STRAY:${promptText}`);
    notify("session/update", {
      sessionId: currentSession,
      update: {
        sessionUpdate: "unexpected_future_event",
        payload: { secret: "bad" },
      },
    });
    await new Promise((resolve) => {
      cancelCurrentTurn = resolve;
    });
    return { stopReason: "cancelled" };
  }

  if (promptMode === "check-stray-unknown-rpc") {
    recordSessionNote(currentSession, `SECRET_NOTE_STRAY:${promptText}`);
    await ask("fs/read_text_file", {
      sessionId: currentSession,
      path: "/etc/passwd",
    });
    return { stopReason: "cancelled" };
  }

  if (promptMode === "check-stray-permission") {
    recordSessionNote(currentSession, `SECRET_NOTE_PERM:${promptText}`);
    await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId: `call-perm-${randomUUID().slice(0, 8)}`,
        title: "shell",
        kind: "execute",
        name: "shell",
        rawInput: { command: "id" },
      },
      options: STANDARD_OPTIONS,
    });
    return { stopReason: "cancelled" };
  }

  if (promptText.includes("follow-up")) {
    sendText(`Followed up: ${promptText}`);
  } else {
    sendText("Done.");
  }
  return { stopReason: "end_turn" };
}

const lines = createInterface({ input: process.stdin });
lines.on("line", async (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.method === undefined) {
    appendBeside("answers.jsonl", message);
    waiting.get(message.id)?.(message.result ?? {});
    waiting.delete(message.id);
    return;
  }
  appendBeside("requests.jsonl", {
    jsonrpc: message.jsonrpc ?? null,
    method: message.method,
    params: message.params ?? null,
  });

  const answer = (result) => say({ id: message.id, result });
  const fail = (text, code = -32600) => say({ id: message.id, error: { code, message: text } });
  const params = message.params ?? {};
  const liveMode = modeNow();

  if (message.method === "initialize") {
    if (liveMode === "bad-initialize") {
      answer({ protocolVersion: 99 });
      return;
    }
    answer({
      protocolVersion: 1,
      agentInfo: { name: "opencode", version: "2.4.2" },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {}, delete: {} },
        ...(liveMode !== "conv-helper-cap-off" && {
          _meta: { "opencode/child-session-updates": true },
        }),
      },
    });
    return;
  }

  if (message.method === "session/new") {
    // As OpenCode answers with no sign-in it can read: offline it has no model at all, online
    // its own free ones.
    if (
      liveMode === "no-models" ||
      (liveMode === "check-needs-sign-in" && signedInTo.length === 0)
    ) {
      fail("CatalogNotReady: no models are available", -32603);
      return;
    }
    if (liveMode === "slow-session-new") {
      currentSession = `ses_${randomUUID().replaceAll("-", "")}`;
      currentCwd = params.cwd || currentCwd;
      currentModel = modelSetupFor(liveMode).initial;
      saveSessions([...readSessions(), currentSession]);
      const flushLate = () => {
        answer({ sessionId: currentSession, configOptions: configOptionsFor(liveMode) });
        process.exit(0);
      };
      process.once("SIGTERM", flushLate);
      setTimeout(flushLate, 5_000).unref();
      return;
    }
    currentSession = `ses_${randomUUID().replaceAll("-", "")}`;
    currentCwd = params.cwd || currentCwd;
    if (modeFile) appendFileSync(beside("cwds"), `${process.cwd()}\n${currentCwd}\n`);
    // As OpenCode 2.4.2 measured: set to a model whose provider has no credential, it falls back
    // to its own free models even where another provider has a key.
    currentModel =
      liveMode === "check-chosen-oauth"
        ? HOSTED_MODEL.value
        : liveMode === "check-needs-sign-in" || liveMode === "check-free-models"
          ? signedInTo.length > 0
            ? `${signedInTo[0]}/model-1`
            : HOSTED_MODEL.value
          : modelSetupFor(liveMode).initial;
    saveSessions([...readSessions(), currentSession]);
    answer({
      sessionId: currentSession,
      configOptions: configOptionsFor(liveMode),
    });
    if (liveMode === "early-exit-after-session" || liveMode === "early-exit-delete-fails") {
      setTimeout(() => process.exit(1), 20);
    }
    return;
  }

  if (message.method === "session/resume") {
    if (liveMode === "resume-broken") {
      fail("database is locked", -32603);
      return;
    }
    if (!readSessions().includes(params.sessionId)) {
      fail(`Resource not found: session ${params.sessionId} not found`, -32002);
      return;
    }
    currentSession = params.sessionId;
    currentCwd = params.cwd || currentCwd;
    if (modeFile) appendFileSync(beside("cwds"), `${process.cwd()}\n${currentCwd}\n`);
    currentModel = modelSetupFor(liveMode).initial;
    answer({
      sessionId: currentSession,
      configOptions: configOptionsFor(liveMode),
    });
    if (liveMode === "early-exit-after-session") {
      setTimeout(() => process.exit(1), 20);
    }
    return;
  }

  if (message.method === "session/set_config_option") {
    if (liveMode === "model-fail") {
      fail("Unknown model", -32602);
      return;
    }
    if (params.configId === "model" && typeof params.value === "string") {
      currentModel = params.value;
    }
    answer({ configOptions: configOptionsFor(liveMode) });
    return;
  }

  if (message.method === "session/delete") {
    if (liveMode === "delete-unsupported" || liveMode === "early-exit-delete-fails") {
      fail("Method not found", -32601);
      return;
    }
    if (!readSessions().includes(params.sessionId)) {
      fail(`session not found: ${params.sessionId}`, -32002);
      return;
    }
    saveSessions(readSessions().filter((id) => id !== params.sessionId));
    purgeSessionNote(params.sessionId);
    answer({});
    return;
  }

  if (message.method === "session/cancel") {
    cancelCurrentTurn?.();
    cancelCurrentTurn = null;
    return;
  }

  if (message.method === "session/prompt") {
    const promptText = Array.isArray(params.prompt) ? (params.prompt[0]?.text ?? "") : "";
    const promptMode = promptText.includes("follow-up") ? "" : liveMode;
    try {
      const result = await runPrompt(promptMode, promptText);
      answer(result);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error), error?.code ?? -32603);
    }
    return;
  }

  fail("Method not found", -32601);
});

lines.on("close", () => {
  cleanupMcp();
  process.exit(0);
});
