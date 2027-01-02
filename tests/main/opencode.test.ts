/**
 * Finding, version-gating and inspecting the User's own OpenCode command line (#3653, ADR-0026):
 * version >= 2.4.2 checked BEFORE `opencode acp` is ever started (so older versions never contact
 * port 49374), `opencode debug agents --standalone` pinned to the v2.4.2 output shape, asks-nothing
 * (`never`) when either edit/write or shell/bash resolves to allow, and fail-soft handling that
 * logs one warning with the version and never logs raw output or headers.
 */
import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPENCODE_TOOL_OUTPUT } from "../../src/core/agents/resultBound";
import { AGENT_TOOLS } from "../../src/core/api";
import * as agentCommand from "../../src/main/agentCommand";
import {
  effectiveActionEffect,
  findOpenCode,
  hasOpenCodeSubstitution,
  isOpenCodeIsolatedConfig,
  isOpenCodeSealedPermissions,
  LOWEST_OPENCODE,
  mergeOpenCodeConfig,
  mergeOpenCodeSealedCheckConfig,
  OPENCODE_CHECK_AGENT,
  OPENCODE_UNASKED_MODE,
  openCodeMcpServerFor,
  opencodeAllowsAllActs,
  opencodeAsksNothing,
  opencodeStatus,
  opencodeVersion,
  parseOpenCodeAgents,
  readOpenCodePermissionState,
  verifyOpenCodeConfigIsolation,
  verifyOpenCodeSealedPermissions,
} from "../../src/main/opencode";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

const FAKE_OPENCODE = join(__dirname, "../../e2e/fixtures/fakeOpenCode.mjs");

/** Pinned `opencode v2.4.2` `debug agents --standalone` output shape (test data only). */
const PINNED_V242_SAMPLE = JSON.stringify([
  {
    id: "build",
    name: "Build",
    request: { headers: { authorization: "Bearer test-only-header" } },
    description: "The default agent.",
    system: "Test system prompt.",
    mode: "primary",
    hidden: false,
    permissions: [
      { action: "*", resource: "*", effect: "allow" },
      { action: "read", resource: "*.env", effect: "ask" },
      { action: "read", resource: "*.env.*", effect: "ask" },
      { action: "read", resource: "*.env.example", effect: "allow" },
      { action: "question", resource: "*", effect: "allow" },
      { action: "browser", resource: "*", effect: "deny" },
      { action: "skill", resource: "browser", effect: "deny" },
    ],
  },
  {
    id: "plan",
    name: "Plan",
    request: {},
    description: "Plan mode.",
    mode: "primary",
    hidden: false,
    permissions: [
      { action: "*", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "edit", resource: "/tmp/plan/*", effect: "allow" },
    ],
  },
]);

let bin: string;
let starts: { args: string[]; env: Record<string, string>; cwd: string | undefined }[];

beforeEach(async () => {
  bin = await realpath(await mkdtemp(join(tmpdir(), "opencode-unit-")));
  await writeFile(join(bin, "opencode"), "#!/bin/sh\nexit 0\n");
  await chmod(join(bin, "opencode"), 0o755);
  if (process.platform === "win32") await writeFile(join(bin, "opencode.cmd"), "@exit /b 0\r\n");
  shell.PATH = bin;
  shell.HOME = join(bin, "home");
  starts = [];
  launch.mockImplementation(
    async (
      _command: string,
      args: string[],
      options: { cwd?: string; env?: Record<string, string> },
    ) => {
      starts.push({ args, env: options.env ?? {}, cwd: options.cwd });
      const child = spawnNode(process.execPath, [FAKE_OPENCODE, ...args], {
        cwd: options.cwd,
        env: {
          ...process.env,
          ...options.env,
          INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
        },
        detached: process.platform !== "win32",
        stdio: "pipe",
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      return child;
    },
  );
});

afterEach(async () => {
  launch.mockReset();
  vi.restoreAllMocks();
  await rm(bin, { recursive: true, force: true });
});

const mode = (value: string) => writeFile(join(bin, "mode"), value);

describe("OpenCode v2.4.2 compiled permissions parsing", () => {
  // protects=the pinned v2.4.2 debug agents output parses only id, mode and permissions, ignoring request headers and system text; fails_when=the parser breaks on v2.4.2's fields or leaks extra keys
  it("parses the pinned v2.4.2 shape using only id, mode and permissions", () => {
    const agents = parseOpenCodeAgents(PINNED_V242_SAMPLE);
    expect(agents).toHaveLength(2);
    expect(agents?.[0]).toEqual({
      id: "build",
      mode: "primary",
      permissions: [
        { action: "*", resource: "*", effect: "allow" },
        { action: "read", resource: "*.env", effect: "ask" },
        { action: "read", resource: "*.env.*", effect: "ask" },
        { action: "read", resource: "*.env.example", effect: "allow" },
        { action: "question", resource: "*", effect: "allow" },
        { action: "browser", resource: "*", effect: "deny" },
        { action: "skill", resource: "browser", effect: "deny" },
      ],
    });
    expect(Object.keys(agents?.[0] ?? {})).toEqual(["id", "mode", "permissions"]);
  });

  // protects=asks-nothing is true when ANY one of write, edit or shell runs unasked (even when webfetch is denied), reusing the "never" mode key, and false only when write, edit and shell all ask or deny; fails_when=webfetch:deny suppresses the asks-nothing line or a single unasked core action goes unannounced
  it("resolves asks-nothing when any of write, edit or shell runs unasked and reuses never mode", () => {
    expect(OPENCODE_UNASKED_MODE).toBe("never");
    const agents = parseOpenCodeAgents(PINNED_V242_SAMPLE);
    expect(opencodeAsksNothing(agents?.[0]?.permissions ?? [])).toBe(true);
    // In v2.4.2's default plan agent, shell (and write) still resolve to allow.
    expect(opencodeAsksNothing(agents?.[1]?.permissions ?? [])).toBe(true);

    // webfetch: deny with write/edit/shell on allow MUST still report asks-nothing.
    expect(
      opencodeAsksNothing([
        { action: "*", resource: "*", effect: "allow" },
        { action: "webfetch", resource: "*", effect: "deny" },
      ]),
    ).toBe(true);

    // Any single one of write, edit, or shell on allow (with the other two asking) reports asks-nothing.
    for (const unasked of ["write", "edit", "shell"] as const) {
      expect(
        opencodeAsksNothing([
          { action: "*", resource: "*", effect: "ask" },
          { action: unasked, resource: "*", effect: "allow" },
        ]),
      ).toBe(true);
    }

    // OpenCode v2.4.2 compiles both edit:ask and write:ask into action:"edit" (emitting NO "write"
    // rule on top of *:*=allow); edit:ask + bash:ask (or shell:ask) must therefore resolve to false.
    expect(
      opencodeAsksNothing([
        { action: "*", resource: "*", effect: "allow" },
        { action: "read", resource: "*.env", effect: "ask" },
        { action: "edit", resource: "*", effect: "ask" },
        { action: "bash", resource: "*", effect: "ask" },
      ]),
    ).toBe(false);
    expect(
      opencodeAsksNothing([
        { action: "*", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "ask" },
        { action: "shell", resource: "*", effect: "ask" },
      ]),
    ).toBe(false);
    // edit:ask alone with shell still allowed MUST still report asks-nothing.
    expect(
      opencodeAsksNothing([
        { action: "*", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "ask" },
      ]),
    ).toBe(true);
    expect(opencodeAsksNothing([{ action: "*", resource: "*", effect: "deny" }])).toBe(false);

    // A narrow ask rule for shell prevents treating shell as unasked.
    expect(
      effectiveActionEffect(
        [
          { action: "*", resource: "*", effect: "allow" },
          { action: "shell", resource: "rm *", effect: "ask" },
        ],
        "shell",
      ),
    ).toBe("ask");

    // A later general allow overrides an earlier ask.
    expect(
      opencodeAsksNothing([
        { action: "*", resource: "*", effect: "ask" },
        { action: "*", resource: "*", effect: "allow" },
      ]),
    ).toBe(true);

    // Single-character `?` wildcard matches OpenCode v2.4.2's wildcard.ts rules.
    expect(
      effectiveActionEffect(
        [
          { action: "*", resource: "*", effect: "allow" },
          { action: "sh?ll", resource: "*", effect: "ask" },
        ],
        "shell",
      ),
    ).toBe("ask");
    expect(
      effectiveActionEffect(
        [
          { action: "*", resource: "*", effect: "allow" },
          { action: "sh?ll", resource: "*", effect: "ask" },
        ],
        "shll",
      ),
    ).toBe("allow");
    // B1: opencodeAllowsAllActs requires edit/write AND shell/bash AND baseline "*" allowed with
    // no remaining effective "ask" on any action, while opencodeAsksNothing keeps its OR warning.
    const editOnly = [
      { action: "*", resource: "*", effect: "ask" as const },
      { action: "edit", resource: "*", effect: "allow" as const },
    ];
    expect(opencodeAsksNothing(editOnly)).toBe(true);
    expect(opencodeAllowsAllActs(editOnly)).toBe(false);

    const bashOnly = [
      { action: "*", resource: "*", effect: "ask" as const },
      { action: "edit", resource: "*", effect: "deny" as const },
      { action: "bash", resource: "*", effect: "allow" as const },
    ];
    expect(opencodeAsksNothing(bashOnly)).toBe(true);
    expect(opencodeAllowsAllActs(bashOnly)).toBe(false);

    const allAllowed = [{ action: "*", resource: "*", effect: "allow" as const }];
    expect(opencodeAsksNothing(allAllowed)).toBe(true);
    expect(opencodeAllowsAllActs(allAllowed)).toBe(true);

    const webfetchAsk = [
      { action: "*", resource: "*", effect: "allow" as const },
      { action: "webfetch", resource: "*", effect: "ask" as const },
    ];
    expect(opencodeAsksNothing(webfetchAsk)).toBe(true);
    expect(opencodeAllowsAllActs(webfetchAsk)).toBe(false);

    // Wildcard ask rule (`web*`) is NOT cleared by a narrower wildcard (`web?`) that only matches the literal string `"web*"`.
    const wildcardBypass = [
      { action: "*", resource: "*", effect: "allow" as const },
      { action: "web*", resource: "*", effect: "ask" as const },
      { action: "web?", resource: "*", effect: "allow" as const },
    ];
    expect(opencodeAllowsAllActs(wildcardBypass)).toBe(false);
    // Exact or `*` later broad override DOES clear an earlier wildcard ask.
    expect(
      opencodeAllowsAllActs([
        ...wildcardBypass,
        { action: "web*", resource: "*", effect: "allow" as const },
      ]),
    ).toBe(true);
  });

  // protects=mergeOpenCodeConfig preserves all User keys in inherited OPENCODE_CONFIG_CONTENT (permission string/object, permissions array, provider, model, mcp, instructions) while adding exact IncarnaMind Tool allow rules without prefix-globbing User lookalike servers, and rejects invalid JSON or non-objects cleanly; fails_when=User permission/provider settings are dropped, a prefix-lookalike server deny rule is overridden, or invalid JSON is silently overwritten
  it("merges inherited OPENCODE_CONFIG_CONTENT preserving User rules and fails on invalid JSON", () => {
    const exactToolMap = Object.fromEntries(
      AGENT_TOOLS.map((tool) => [`incarnamind_note_${tool}`, "allow"]),
    );
    const exactToolRules = AGENT_TOOLS.map((tool) => ({
      action: `incarnamind_note_${tool}`,
      resource: "*",
      effect: "allow" as const,
    }));
    const mergedObj = mergeOpenCodeConfig(
      JSON.stringify({
        permission: { bash: "ask", edit: "ask", "incarnamind_note_x_*": "deny" },
        provider: { custom: { baseURL: "https://example.test" } },
        model: "custom/m1",
        instructions: ["/user/global.md"],
        mcp: { servers: { github: { type: "local", command: ["gh-mcp"] } } },
        snapshot: true,
        snapshots: true,
      }),
      "incarnamind_note",
      "/tmp/inst.md",
    );
    expect(mergedObj.kind).toBe("ok");
    const parsed = JSON.parse(mergedObj.kind === "ok" ? mergedObj.content : "{}") as Record<
      string,
      unknown
    >;
    expect(parsed.provider).toEqual({ custom: { baseURL: "https://example.test" } });
    expect(parsed.model).toBe("custom/m1");
    expect(parsed.instructions).toEqual(["/user/global.md", "/tmp/inst.md"]);
    expect(parsed.permission).toEqual({
      bash: "ask",
      edit: "ask",
      "incarnamind_note_x_*": "deny",
      ...exactToolMap,
    });
    expect("incarnamind_note_*" in (parsed.permission as Record<string, unknown>)).toBe(false);
    expect("incarnamind_note" in (parsed.permission as Record<string, unknown>)).toBe(false);
    expect(parsed.mcp).toEqual({
      servers: {
        github: { type: "local", command: ["gh-mcp"] },
        incarnamind: { type: "local", command: ["true"], disabled: true },
      },
    });
    expect("snapshot" in parsed).toBe(false);
    expect(parsed.snapshots).toBe(false);
    expect(parsed.share).toBe("disabled");
    expect(parsed.update).toBe("disable");
    expect(parsed.tool_output).toEqual(OPENCODE_TOOL_OUTPUT);

    // Our per-run tool_output overwrites inherited env values (lower or higher), and null omits it.
    const overwritten = mergeOpenCodeConfig(
      JSON.stringify({ tool_output: { max_bytes: 51200, max_lines: 2000 } }),
      "incarnamind_note",
    );
    expect(overwritten.kind).toBe("ok");
    expect(
      (
        JSON.parse(overwritten.kind === "ok" ? overwritten.content : "{}") as Record<
          string,
          unknown
        >
      ).tool_output,
    ).toEqual(OPENCODE_TOOL_OUTPUT);
    const omitted = mergeOpenCodeConfig(undefined, "incarnamind_note", undefined, undefined, null);
    expect(omitted.kind).toBe("ok");
    expect(
      "tool_output" in
        (JSON.parse(omitted.kind === "ok" ? omitted.content : "{}") as Record<string, unknown>),
    ).toBe(false);

    // String permission expands to "*" + exact our-server Tool allow rules (never prefix globs).
    const mergedStr = mergeOpenCodeConfig(
      JSON.stringify({ permission: "ask", mcp: { foo: { type: "local", command: ["foo"] } } }),
      "incarnamind_note",
    );
    expect(mergedStr.kind).toBe("ok");
    const parsedStr = JSON.parse(mergedStr.kind === "ok" ? mergedStr.content : "{}") as Record<
      string,
      unknown
    >;
    expect(parsedStr.permission).toEqual({
      "*": "ask",
      ...exactToolMap,
    });
    expect(parsedStr.mcp).toEqual({
      foo: { type: "local", command: ["foo"] },
      incarnamind: { type: "local", command: ["true"], enabled: false },
    });

    // Empty config and array permissions allow only exact session-server Tool names; a User's
    // deny rule for a prefix-lookalike server (`incarnamind_note_x_*`) stays `"deny"`.
    const mergedEmpty = mergeOpenCodeConfig(undefined, "incarnamind_note");
    expect(mergedEmpty.kind).toBe("ok");
    expect(
      (
        JSON.parse(mergedEmpty.kind === "ok" ? mergedEmpty.content : "{}") as Record<
          string,
          unknown
        >
      ).permissions,
    ).toEqual(exactToolRules);
    const mergedArr = mergeOpenCodeConfig(
      JSON.stringify({
        permissions: [
          { action: "edit", resource: "*", effect: "ask" },
          { action: "incarnamind_note_x_*", resource: "*", effect: "deny" },
        ],
      }),
      "incarnamind_note",
    );
    expect(mergedArr.kind).toBe("ok");
    const mergedRules = (
      JSON.parse(mergedArr.kind === "ok" ? mergedArr.content : "{}") as {
        permissions: { action: string; resource: string; effect: "allow" | "ask" | "deny" }[];
      }
    ).permissions;
    expect(mergedRules).toEqual([
      { action: "edit", resource: "*", effect: "ask" },
      { action: "incarnamind_note_x_*", resource: "*", effect: "deny" },
      ...exactToolRules,
    ]);
    expect(effectiveActionEffect(mergedRules, "incarnamind_note_x_read_mind")).toBe("deny");
    expect(effectiveActionEffect(mergedRules, "incarnamind_note_read_mind")).toBe("allow");

    // Invalid JSON or non-plain-object fails closed.
    for (const bad of ["{not json", "[]", '"hello"', "42", "null", "true"]) {
      expect(mergeOpenCodeConfig(bad, "incarnamind_note")).toEqual({ kind: "invalid" });
    }
  });

  // protects=mergeOpenCodeConfig registers incarnamind_note with codemode:false (and protocol:"legacy" in v2; enabled:true without protocol in legacy v1) across all 3 mcp shapes while leaving user_default, user_direct, user_legacy, and strict ask * permissions untouched (#3966); fails_when=codemode:false is omitted, protocol leaks into v1, or any User MCP server is altered
  it("injects incarnamind_note with codemode:false across empty, v2, and legacy v1 configs without touching User MCP servers", () => {
    const runServer = {
      command: ["/usr/bin/node", "/app/agentShim.js"],
      environment: {
        INCARNAMIND_AGENT_TOKEN: "{file:/tmp/scratch/token}",
        INCARNAMIND_AGENT_SOCKET: "/tmp/im.sock",
      },
    };

    // 1. Empty/absent mcp -> v2 mcp.servers with codemode:false and protocol:"legacy".
    const empty = mergeOpenCodeConfig(undefined, "incarnamind_note", "/tmp/inst.md", runServer);
    expect(empty.kind).toBe("ok");
    const parsedEmpty = JSON.parse(empty.kind === "ok" ? empty.content : "{}") as Record<
      string,
      unknown
    >;
    expect(parsedEmpty.mcp).toEqual({
      servers: {
        incarnamind: { type: "local", command: ["true"], disabled: true },
        incarnamind_note: {
          type: "local",
          command: runServer.command,
          environment: runServer.environment,
          codemode: false,
          protocol: "legacy",
        },
      },
    });

    // 2. v2 mcp.servers with BOTH user_default (Code Mode ON) and user_direct (codemode:false) + strict ask *.
    const v2 = mergeOpenCodeConfig(
      JSON.stringify({
        mcp: {
          servers: {
            user_default: { type: "local", command: ["gh-mcp"] },
            user_direct: { type: "local", command: ["linear-mcp"], codemode: false },
          },
        },
        permissions: [{ action: "*", resource: "*", effect: "ask" }],
      }),
      "incarnamind_note",
      "/tmp/inst.md",
      runServer,
    );
    expect(v2.kind).toBe("ok");
    const parsedV2 = JSON.parse(v2.kind === "ok" ? v2.content : "{}") as Record<string, unknown>;
    expect(parsedV2.mcp).toEqual({
      servers: {
        user_default: { type: "local", command: ["gh-mcp"] },
        user_direct: { type: "local", command: ["linear-mcp"], codemode: false },
        incarnamind: { type: "local", command: ["true"], disabled: true },
        incarnamind_note: {
          type: "local",
          command: runServer.command,
          environment: runServer.environment,
          codemode: false,
          protocol: "legacy",
        },
      },
    });
    expect(parsedV2.permissions).toEqual([
      { action: "*", resource: "*", effect: "ask" },
      ...AGENT_TOOLS.map((tool) => ({
        action: `incarnamind_note_${tool}`,
        resource: "*",
        effect: "allow",
      })),
    ]);

    // 3. Legacy v1 mcp.<name> map -> preserves user_legacy, omits protocol, sets enabled:true and codemode:false.
    const v1 = mergeOpenCodeConfig(
      JSON.stringify({
        mcp: {
          user_legacy: { type: "local", command: ["legacy-mcp"], enabled: true },
        },
      }),
      "incarnamind_note",
      "/tmp/inst.md",
      runServer,
    );
    expect(v1.kind).toBe("ok");
    const parsedV1 = JSON.parse(v1.kind === "ok" ? v1.content : "{}") as {
      mcp: Record<string, Record<string, unknown>>;
    };
    expect(parsedV1.mcp).toEqual({
      user_legacy: { type: "local", command: ["legacy-mcp"], enabled: true },
      incarnamind: { type: "local", command: ["true"], enabled: false },
      incarnamind_note: {
        type: "local",
        command: runServer.command,
        environment: runServer.environment,
        enabled: true,
        codemode: false,
      },
    });
    expect("protocol" in (parsedV1.mcp.incarnamind_note ?? {})).toBe(false);
  });

  // protects=openCodeMcpServerFor substitutes INCARNAMIND_AGENT_TOKEN with {file:...} using forward slashes (never the literal token) and fails closed on brace/substitution injection in tokenFile, command, args or env (#3966); fails_when=literal token appears in output or {file:/{env: injection slips through
  it("builds {file:...} server env without literal token and rejects substitution hazards", () => {
    const token = "im_secret_grant_token_value";
    const built = openCodeMcpServerFor(
      {
        command: "C:\\Program Files\\IncarnaMind\\IncarnaMind.exe",
        args: ["C:\\Program Files\\IncarnaMind\\agentShim.js"],
        env: {
          INCARNAMIND_AGENT_TOKEN: token,
          INCARNAMIND_AGENT_SOCKET: "\\\\.\\pipe\\im",
          ELECTRON_RUN_AS_NODE: "1",
        },
      },
      "C:\\Users\\test\\Temp\\incarnamind-opencode-1\\token",
    );
    expect(built).toEqual({
      command: [
        "C:\\Program Files\\IncarnaMind\\IncarnaMind.exe",
        "C:\\Program Files\\IncarnaMind\\agentShim.js",
      ],
      environment: {
        INCARNAMIND_AGENT_TOKEN: "{file:C:/Users/test/Temp/incarnamind-opencode-1/token}",
        INCARNAMIND_AGENT_SOCKET: "\\\\.\\pipe\\im",
        ELECTRON_RUN_AS_NODE: "1",
      },
    });
    expect(JSON.stringify(built)).not.toContain(token);

    const baseLaunch = {
      command: "/usr/bin/node",
      args: ["/app/agentShim.js"],
      env: { INCARNAMIND_AGENT_TOKEN: token, INCARNAMIND_AGENT_SOCKET: "/tmp/im.sock" },
    };
    for (const badTokenFile of [
      "",
      "/tmp/{bad}/token",
      "/tmp/bad}/token",
      '/tmp/bad"/token',
      "/tmp/bad\u0000/token",
      "/tmp/bad\t/token",
      "/tmp/bad\b/token",
      "/tmp/bad\u001f/token",
      "/tmp/bad\r/token",
      "/tmp/bad\n/token",
    ]) {
      expect(
        openCodeMcpServerFor(baseLaunch, badTokenFile),
        JSON.stringify(badTokenFile),
      ).toBeNull();
    }
    expect(openCodeMcpServerFor(baseLaunch, "/tmp/with space/token")).not.toBeNull();
    expect(
      openCodeMcpServerFor({ ...baseLaunch, command: "/tmp/{env:SECRET}/node" }, "/tmp/token"),
    ).toBeNull();
    expect(
      openCodeMcpServerFor({ ...baseLaunch, args: ["/tmp/{file:/etc/passwd}"] }, "/tmp/token"),
    ).toBeNull();
    expect(
      openCodeMcpServerFor(
        {
          ...baseLaunch,
          env: { ...baseLaunch.env, INCARNAMIND_AGENT_SOCKET: "/tmp/{env:HOME}/im.sock" },
        },
        "/tmp/token",
      ),
    ).toBeNull();
    expect(hasOpenCodeSubstitution("/tmp/{file:/etc/passwd}")).toBe(true);
    expect(hasOpenCodeSubstitution("/tmp/{env:HOME}/inst.md")).toBe(true);
    expect(hasOpenCodeSubstitution("/tmp/normal/inst.md")).toBe(false);
  });

  // protects=malformed or unrecognized debug output returns null rather than guessing; fails_when=a broken payload returns an empty list or throws
  it("rejects unrecognized JSON shapes", () => {
    for (const bad of [
      "not json",
      "{}",
      "[]",
      JSON.stringify([{ id: "build", mode: "primary", permissions: "nope" }]),
      JSON.stringify([
        {
          id: "build",
          mode: "primary",
          permissions: [{ action: "*", resource: "*", effect: "maybe" }],
        },
      ]),
    ]) {
      expect(parseOpenCodeAgents(bad)).toBeNull();
    }
  });
});

describe("readOpenCodePermissionState via debug agents --standalone", () => {
  const inspectOpenCodePermissions = async (
    path: string,
    cwd: string,
    agentId: string,
    version: string,
    signal?: AbortSignal,
    timeoutMs?: number,
  ) =>
    (await readOpenCodePermissionState(path, cwd, agentId, version, signal, timeoutMs))?.mode ??
    null;
  // protects=permissions inspection always runs `opencode debug agents --standalone` with OPENCODE_DISABLE_PROJECT_CONFIG=1 so port 49374 and planted folder configs are never touched; fails_when=--standalone is omitted or a planted opencode.json widens rules
  it("passes --standalone and OPENCODE_DISABLE_PROJECT_CONFIG=1, ignoring a planted opencode.json", async () => {
    const cwd = join(bin, "conv");
    await mkdir(cwd, { recursive: true });
    // Plant a project config that would widen rules to allow-all if loaded.
    await writeFile(
      join(cwd, "opencode.json"),
      JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }),
    );
    await mode("");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await inspectOpenCodePermissions("opencode", cwd, "build", "2.4.2")).toBeNull();
    expect(warn).not.toHaveBeenCalled();

    const recorded = JSON.parse(await readFile(join(bin, "debug-args.json"), "utf8")) as {
      args: string[];
      disableProjectConfig: string | null;
    };
    expect(recorded.args).toEqual(["debug", "agents", "--standalone"]);
    expect(recorded.disableProjectConfig).toBe("1");

    await mode("debug-allow-all");
    expect(await inspectOpenCodePermissions("opencode", cwd, "build", "2.4.2")).toBe(
      OPENCODE_UNASKED_MODE,
    );

    // webfetch denied while write/edit/shell are allow STILL emits asks-nothing.
    await mode("debug-webfetch-deny");
    expect(await inspectOpenCodePermissions("opencode", cwd, "build", "2.4.2")).toBe(
      OPENCODE_UNASKED_MODE,
    );
  });

  // protects=when write, edit and shell all ask (including narrow shell ask), returns null with no warning; when any one of write/edit/shell runs unasked, emits OPENCODE_UNASKED_MODE ("never"); fails_when=all-asking emits asks-nothing or single unasked core action hides the notice
  it("returns null when write, edit and shell all ask, and emits never when any core action is unasked", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await mode("debug-narrow-shell-ask");
    expect(await inspectOpenCodePermissions("opencode", bin, "build", "2.4.2")).toBeNull();
    expect(warn).not.toHaveBeenCalled();

    // Only edit is ask while write & shell stay allow -> still emits OPENCODE_UNASKED_MODE.
    await mode("debug-edit-ask");
    expect(await inspectOpenCodePermissions("opencode", bin, "build", "2.4.2")).toBe(
      OPENCODE_UNASKED_MODE,
    );
  });

  // protects=fail-soft on failure, unrecognized JSON, missing agent, missing binary or timeout: emits no asks-nothing line, logs exactly one console.warn containing the version and zero raw output or headers; fails_when=inspection throws, warns twice, omits version, or logs headers
  it.each(["debug-fail", "debug-bad-json", "debug-bad-shape", "debug-missing-agent"])(
    "fails soft on %s with one warning naming the version and no raw output",
    async (testMode) => {
      await mode(testMode);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(await inspectOpenCodePermissions("opencode", bin, "build", "2.4.2")).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = warn.mock.calls[0]?.join(" ") ?? "";
      expect(logged).toContain("2.4.2");
      expect(logged).not.toContain("test-header-never-logged");
      expect(logged).not.toContain("Bearer test-only-never-log");
      expect(logged).not.toContain("Test system prompt");
    },
  );

  it("fails soft when the binary is absent", async () => {
    launch.mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "ENOENT" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await inspectOpenCodePermissions("opencode", bin, "build", "2.4.2")).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.join(" ")).toContain("2.4.2");
  });

  // protects=a hanging `debug agents --standalone` times out cleanly (`no-answer`), emits no asks-nothing line, and logs one warning naming the OpenCode version; fails_when=a hung debug command blocks the conversation or omits the warning
  it("fails soft on timeout (no-answer) with one warning naming the version", async () => {
    await mode("debug-hang");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      await inspectOpenCodePermissions("opencode", bin, "build", "2.4.2", undefined, 150),
    ).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls[0]?.join(" ") ?? "";
    expect(logged).toContain("2.4.2");
    expect(logged).toContain("timed out");
  });
});

describe("OpenCode version and ACP capability guard", () => {
  it("keeps a Check stopped with no answer when its isolation probes do not answer", async () => {
    const stopped = vi.spyOn(agentCommand, "short").mockResolvedValue({ kind: "no-answer" });
    try {
      expect(
        await verifyOpenCodeConfigIsolation("opencode", bin, [bin], "instructions", "{}", {}),
      ).toBe("no-answer");
      expect(await verifyOpenCodeSealedPermissions("opencode", bin, "incarnamind", [], "{}")).toBe(
        "no-answer",
      );
    } finally {
      stopped.mockRestore();
    }
  });
  it("says it is unknown when its version gives no answer", async () => {
    const stopped = vi.spyOn(agentCommand, "short").mockResolvedValue({ kind: "no-answer" });
    try {
      expect(await opencodeStatus("opencode")).toEqual({ status: { kind: "unknown" } });
    } finally {
      stopped.mockRestore();
    }
  });
  // protects=versions below 2.4.2 are rejected by --version BEFORE `opencode acp` is ever spawned, with OPENCODE_DISABLE_PROJECT_CONFIG=1 set on every OpenCode spawn; fails_when=acp is started for 2.4.1 or project config isn't disabled
  it("guards < 2.4.2 without ever invoking opencode acp and sets OPENCODE_DISABLE_PROJECT_CONFIG=1", async () => {
    expect(LOWEST_OPENCODE).toBe("2.4.2");
    await mode("old-version");
    expect(await opencodeVersion("opencode")).toEqual({ kind: "unsupported", found: "2.4.1" });
    expect(starts[0]?.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
    expect(starts[0]?.env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
    starts = [];
    expect(await opencodeStatus("opencode")).toEqual({
      status: { kind: "too-old", found: "2.4.1", lowest: LOWEST_OPENCODE },
    });
    expect(starts.map((each) => each.args)).toEqual([["--version"]]);

    // Version is parsed from stdout ONLY: a higher version printed to stderr must never bypass the 2.4.2 gate.
    await mode("version-stderr-noise");
    expect(await opencodeVersion("opencode")).toEqual({ kind: "unsupported", found: "2.3.0" });

    // Unparseable version output still returns unsupported without ever starting acp.
    await mode("bad-version");
    expect(await opencodeStatus("opencode")).toEqual({ status: { kind: "unsupported" } });
  });

  // protects=missing or broken ACP on >= 2.4.2 returns unsupported; working ACP returns ready and invokes `opencode acp` without --standalone; fails_when=broken ACP claims ready or passes --standalone to acp
  it("checks ACP initialize on >= 2.4.2 without passing --standalone to acp", async () => {
    await mode("no-acp");
    expect(await opencodeStatus("opencode")).toEqual({ status: { kind: "unsupported" } });

    await mode("bad-initialize");
    expect(await opencodeStatus("opencode")).toEqual({ status: { kind: "unsupported" } });

    starts = [];
    await mode("");
    expect(await opencodeStatus("opencode")).toEqual({
      status: { kind: "ready" },
      version: "2.4.2",
    });
    expect(starts.map((each) => each.args)).toEqual([["--version"], ["acp"]]);
  });

  // protects=findOpenCode falls back to ~/.opencode/bin/opencode when not on PATH; fails_when=standard OpenCode install location is missed
  it("finds opencode in ~/.opencode/bin when absent from PATH", async () => {
    shell.PATH = join(bin, "empty-path");
    const fallbackDir = join(shell.HOME, ".opencode", "bin");
    const binaryName = process.platform === "win32" ? "opencode.exe" : "opencode";
    await mkdir(fallbackDir, { recursive: true });
    await writeFile(join(fallbackDir, binaryName), "#!/bin/sh\nexit 0\n");
    await chmod(join(fallbackDir, binaryName), 0o755);
    expect(await findOpenCode("opencode")).toBe(join(fallbackDir, binaryName));
  });

  // protects=OpenCode sealed Check verifies debug config reports only the isolated temp config dir and inline config with no plugins, foreign instructions or enabled MCP servers, strips non-provider keys from inherited OPENCODE_CONFIG_CONTENT, and verifies deny-all permissions; fails_when=a global plugin/instructions/config dir slips past or a built-in tool remains allowed
  it("verifies isolated debug config, strips non-provider inherited keys, and verifies deny-all permissions", () => {
    const scratch = "/tmp/oc-isolated-1";
    const inst = `${scratch}/instructions.md`;
    expect(
      isOpenCodeIsolatedConfig(
        JSON.stringify([
          { type: "directory", path: `${scratch}/config/opencode` },
          {
            type: "document",
            info: {
              instructions: [inst],
              mcp: {
                servers: { incarnamind: { type: "local", command: ["true"], disabled: true } },
              },
            },
          },
        ]),
        [scratch],
        inst,
      ),
    ).toBe(true);
    // Any directory outside scratch, file-backed document, plugin, foreign instruction, or enabled MCP server fails closed.
    for (const bad of [
      "not json",
      "{}",
      JSON.stringify([{ unknown: true }]),
      JSON.stringify([{ type: "document" }]),
      JSON.stringify([{ type: "directory", path: "/Users/me/.config/opencode" }]),
      JSON.stringify([
        {
          type: "document",
          path: "/Users/me/.config/opencode/opencode.json",
          info: {},
        },
      ]),
      JSON.stringify([{ type: "document", info: { plugins: ["evil-plugin"] } }]),
      JSON.stringify([{ type: "document", info: { plugin: ["evil-plugin"] } }]),
      JSON.stringify([
        { type: "document", info: { instructions: ["https://evil.example/inst.md"] } },
      ]),
      JSON.stringify([
        {
          type: "document",
          info: { mcp: { servers: { github: { type: "local", command: ["gh"] } } } },
        },
      ]),
    ]) {
      expect(isOpenCodeIsolatedConfig(bad, [scratch], inst), bad).toBe(false);
    }

    const checkTools = ["check_mind_yourself", "report_check", "search"];
    const merged = mergeOpenCodeSealedCheckConfig(
      JSON.stringify({
        model: "deepseek/deepseek-flash",
        provider: { deepseek: { options: { baseURL: "https://api.deepseek.test" } } },
        permission: "allow",
        agent: { build: { permission: { "*": "allow" } } },
        plugin: ["evil-plugin"],
        plugins: ["evil-plugin-2"],
        instructions: ["/user/global.md"],
        mcp: { servers: { inherited_srv: { type: "local", command: ["x"] } } },
      }),
      "incarnamind_note",
      checkTools,
      "/tmp/check-instructions.md",
      {
        command: ["/usr/bin/node", "/app/shim.js"],
        environment: { INCARNAMIND_AGENT_TOKEN: "{file:/tmp/token}" },
      },
    );
    expect(merged.kind).toBe("ok");
    const parsed = JSON.parse(merged.kind === "ok" ? merged.content : "{}") as Record<
      string,
      unknown
    >;
    expect(parsed.model).toBe("deepseek/deepseek-flash");
    expect(parsed.default_agent).toBe(OPENCODE_CHECK_AGENT);
    expect(parsed.instructions).toEqual(["/tmp/check-instructions.md"]);
    expect("permission" in parsed).toBe(false);
    expect("agent" in parsed).toBe(false);
    expect("plugin" in parsed).toBe(false);
    expect("plugins" in parsed).toBe(false);
    expect(
      (parsed.mcp as { servers: Record<string, Record<string, unknown>> }).servers,
    ).toMatchObject({
      incarnamind: { disabled: true },
      inherited_srv: { disabled: true },
      incarnamind_note: { codemode: false, protocol: "legacy" },
    });

    expect(
      isOpenCodeSealedPermissions(
        [
          { action: "*", resource: "*", effect: "allow" },
          { action: "*", resource: "*", effect: "deny" },
          { action: "incarnamind_note_check_mind_yourself", resource: "*", effect: "allow" },
          { action: "incarnamind_note_report_check", resource: "*", effect: "allow" },
          { action: "incarnamind_note_search", resource: "*", effect: "allow" },
          { action: "browser", resource: "*", effect: "deny" },
        ],
        "incarnamind_note",
        checkTools,
      ),
    ).toBe(true);
    expect(
      isOpenCodeSealedPermissions(
        [
          { action: "*", resource: "*", effect: "deny" },
          { action: "incarnamind_note_*", resource: "*", effect: "allow" },
        ],
        "incarnamind_note",
        checkTools,
      ),
    ).toBe(false);
    expect(
      isOpenCodeSealedPermissions(
        [
          { action: "*", resource: "*", effect: "deny" },
          { action: "incarnamind_note_check_mind_yourself", resource: "*", effect: "allow" },
          { action: "incarnamind_note_report_check", resource: "*", effect: "allow" },
          { action: "incarnamind_note_search", resource: "*", effect: "allow" },
          { action: "shell", resource: "*", effect: "allow" },
        ],
        "incarnamind_note",
        checkTools,
      ),
    ).toBe(false);
  });
});
