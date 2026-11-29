/**
 * Finding, version-gating and inspecting the User's own OpenCode command line (#3653, ADR-0026):
 * version >= 2.4.2 checked BEFORE `opencode acp` is ever started (so older versions never contact
 * port 49374), `opencode debug agents --standalone` pinned to the v2.4.2 output shape, asks-nothing
 * only when none of write/edit/shell/webfetch asks and all four resolve to allow, and fail-soft
 * handling that logs one warning with the version and never logs raw output or headers.
 */
import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  effectiveActionEffect,
  findOpenCode,
  inspectOpenCodePermissions,
  LOWEST_OPENCODE,
  OPENCODE_UNASKED_MODE,
  opencodeAsksNothing,
  opencodeStatus,
  opencodeVersion,
  parseOpenCodeAgents,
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

  // protects=asks-nothing is true only when none of write, edit, shell and webfetch asks and all four resolve to allow; fails_when=a single asking action or plan mode still claims asks-nothing
  it("resolves asks-nothing across write, edit, shell and webfetch", () => {
    const agents = parseOpenCodeAgents(PINNED_V242_SAMPLE);
    expect(opencodeAsksNothing(agents?.[0]?.permissions ?? [])).toBe(true);
    expect(opencodeAsksNothing(agents?.[1]?.permissions ?? [])).toBe(false);

    for (const action of ["write", "edit", "shell", "webfetch", "bash"] as const) {
      expect(
        opencodeAsksNothing([
          { action: "*", resource: "*", effect: "allow" },
          { action, resource: "*", effect: "ask" },
        ]),
      ).toBe(false);
    }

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

describe("inspectOpenCodePermissions via debug agents --standalone", () => {
  // protects=permissions inspection always runs `opencode debug agents --standalone` with OPENCODE_DISABLE_PROJECT_CONFIG=1 so port 49374 and planted folder configs are never touched; fails_when=--standalone is omitted or a planted opencode.json widens rules
  it("passes --standalone and OPENCODE_DISABLE_PROJECT_CONFIG=1, ignoring a planted opencode.json", async () => {
    const cwd = join(bin, "conv");
    await mkdir(cwd, { recursive: true });
    // Plant a project config that would widen rules to allow-all if loaded.
    await writeFile(
      join(cwd, "opencode.json"),
      JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }),
    );
    await mode("debug-edit-ask");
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
  });

  // protects=every partial-ask setting (write, edit, shell, webfetch, narrow shell) returns null with no warning; fails_when=any asking rule shows the asks-nothing line
  it.each([
    "debug-write-ask",
    "debug-edit-ask",
    "debug-shell-ask",
    "debug-webfetch-ask",
    "debug-narrow-shell-ask",
  ])("returns null with no warning when %s", async (testMode) => {
    await mode(testMode);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await inspectOpenCodePermissions("opencode", bin, "build", "2.4.2")).toBeNull();
    expect(warn).not.toHaveBeenCalled();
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
  // protects=versions below 2.4.2 are rejected by --version BEFORE `opencode acp` is ever spawned, with OPENCODE_DISABLE_PROJECT_CONFIG=1 set on every OpenCode spawn; fails_when=acp is started for 2.4.1 or project config isn't disabled
  it("guards < 2.4.2 without ever invoking opencode acp and sets OPENCODE_DISABLE_PROJECT_CONFIG=1", async () => {
    expect(LOWEST_OPENCODE).toBe("2.4.2");
    await mode("old-version");
    expect(await opencodeVersion("opencode")).toEqual({ kind: "unsupported", found: "2.4.1" });
    expect(starts[0]?.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
    expect(starts[0]?.env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
    starts = [];
    expect(await opencodeStatus("opencode")).toEqual({ status: { kind: "unsupported" } });
    expect(starts.map((each) => each.args)).toEqual([["--version"]]);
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
});
