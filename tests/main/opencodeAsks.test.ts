/**
 * How an OpenCode ACP permission request maps to the shared approval card (#3653): Deny and Allow
 * once ONLY (never allow_always), whole untruncated JS `code` for `execute` tool calls, clean
 * handling of IncarnaMind's own run server (`incarnamind_note`), and steering-file/command
 * protection across Claude Code, Codex AND OpenCode.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { actionOf as claudeActionOf, steeringAnswer } from "../../src/main/claudeCodeAsks";
import { questionOf as codexQuestionOf } from "../../src/main/codexAsks";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  isDirectOurOpenCodeServer,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "../../src/main/opencodeAsks";
import { agentSteering, type Places } from "../../src/main/ownPlaces";

const HOME = "/Users/someone";
const CODEX_HOME = join(HOME, ".codex");
const OPENCODE_CONFIG = join(HOME, ".config", "opencode");
const OPENCODE_DATA = join(HOME, ".local", "share", "opencode");
const FOLDER = "/data/conversations/c1";
const SERVER = "incarnamind_note";

const places: Places = {
  folders: [FOLDER],
  home: HOME,
  codexHome: CODEX_HOME,
  opencodeConfig: OPENCODE_CONFIG,
  opencodeData: OPENCODE_DATA,
};
const steering = agentSteering(places);

const OPTIONS = [
  { optionId: "once", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

describe("OpenCode ACP approval card mapping (#3653)", () => {
  // protects=OpenCode cards expose ONLY Deny and Allow once (never allow_always, which has no pattern/scope and writes a global rule to opencode.db); fails_when=suggested or forRequest is non-empty or answer sends allow_always
  it("offers Deny and Allow once only, omitting allow_always", () => {
    const tool = {
      toolCallId: "call-1",
      name: "shell",
      kind: "execute",
      rawInput: { command: "touch marker.txt", description: "Create the marker file" },
    };
    const asked = questionOfOpenCode({ options: OPTIONS }, tool, places, steering, SERVER);
    expect(asked).toMatchObject({
      step: "call-1",
      action: {
        kind: "command",
        value: "touch marker.txt",
        description: "Create the marker file",
      },
      suggested: [],
    });
    expect(asked?.forRequest).toBeUndefined();
    expect(asked?.answer("once")).toEqual({
      outcome: { outcome: "selected", optionId: "once" },
    });
    expect(asked?.answer("deny")).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    // Fail closed: any answer other than "once" never selects allow_always.
    expect(asked?.answer("suggested")).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(asked?.answer("request")).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
  });

  // protects=an execute tool-server wrapper shows the WHOLE rawInput.code untruncated as a command; fails_when=long multi-line code is cut or hidden
  it("shows the whole untruncated code for execute tool calls", () => {
    const lines = Array.from(
      { length: 20 },
      (_, i) => `const line${i} = await tools.probe.run(${i});`,
    );
    const code = `${lines.join("\n")}\nreturn "FINAL_LINE_INTACT";`;
    const tool = {
      toolCallId: "call-exec",
      name: "execute",
      kind: "other",
      rawInput: { code },
    };
    const asked = questionOfOpenCode({ options: OPTIONS }, tool, places, steering, SERVER);
    expect(asked?.action).toEqual({
      kind: "command",
      value: code,
    });
    expect(asked?.action.value).toContain("FINAL_LINE_INTACT");
    expect(asked?.action.value).toBe(code);
  });

  // protects=write, edit, webfetch, websearch and read tool calls map cleanly with diffs, hosts and paths; fails_when=a tool kind loses its diff or host
  it("maps write, edit, webfetch, websearch and read tool calls", () => {
    const writePath = join(FOLDER, "draft.md");
    expect(
      actionOfOpenCodeTool(
        {
          name: "write",
          kind: "edit",
          rawInput: { filePath: writePath, content: "One\nTwo\n" },
          content: [{ type: "diff", path: writePath, oldText: null, newText: "One\nTwo\n" }],
        },
        places,
        steering,
        SERVER,
      ),
    ).toEqual({
      kind: "write",
      value: "draft.md",
      inFolder: true,
      content: "One\nTwo\n",
      size: { kind: "new", count: 2 },
    });

    const editPath = join(FOLDER, "notes.md");
    expect(
      actionOfOpenCodeTool(
        {
          name: "edit",
          kind: "edit",
          rawInput: { filePath: editPath },
          content: [{ type: "diff", path: editPath, oldText: "old\n", newText: "new\nline2\n" }],
        },
        places,
        steering,
        SERVER,
      ),
    ).toEqual({
      kind: "change",
      value: "notes.md",
      inFolder: true,
      change: "- old\n+ new\n+ line2",
      size: { kind: "changes", count: 2 },
    });

    expect(
      actionOfOpenCodeTool(
        { name: "webfetch", kind: "fetch", rawInput: { url: "https://example.com/tides" } },
        places,
        steering,
        SERVER,
      ),
    ).toEqual({ kind: "web", value: "https://example.com/tides", host: "example.com" });

    expect(
      actionOfOpenCodeTool(
        { name: "websearch", kind: "search", rawInput: { query: "Kestrel Bay ferry" } },
        places,
        steering,
        SERVER,
      ),
    ).toEqual({ kind: "search", value: "Kestrel Bay ferry" });

    expect(
      actionOfOpenCodeTool(
        { name: "read", kind: "read", rawInput: { filePath: join(FOLDER, ".env") } },
        places,
        steering,
        SERVER,
      ),
    ).toEqual({ kind: "read", value: ".env", inFolder: true });
  });

  // protects=sequential toolCall updates on the same toolCallId merge without discarding earlier input; fails_when=a follow-up update with empty rawInput wipes the first
  it("merges sequential toolCall updates without wiping earlier details", () => {
    const first = {
      toolCallId: "call-ext",
      name: "edit",
      rawInput: { filePath: "/outside/a.md" },
      locations: [{ path: "/outside/a.md" }],
    };
    const merged = mergeOpenCodeToolCall(first, {
      toolCallId: "call-ext",
      status: "completed",
      rawInput: {},
    });
    expect(merged.rawInput).toEqual({ filePath: "/outside/a.md" });
    expect(merged.status).toBe("completed");
  });

  // protects=incarnamind_note direct asks and execute wrappers are distinguished from external tool servers; fails_when=a mixed execute call calling another server is silently bypassed or treated as ours
  it("distinguishes incarnamind_note calls from external tool servers", () => {
    expect(isDirectOurOpenCodeServer({ name: "incarnamind_note_read_mind" }, SERVER)).toBe(true);
    expect(isDirectOurOpenCodeServer({ name: "incarnamind_note:search" }, SERVER)).toBe(true);
    expect(isDirectOurOpenCodeServer({ name: "probe_stub_ping" }, SERVER)).toBe(false);

    expect(
      isOnlyOurOpenCodeServer(
        {
          name: "execute",
          rawInput: { code: 'return await tools.incarnamind_note.search({ query: "x" });' },
        },
        SERVER,
      ),
    ).toBe(true);
    expect(
      isOnlyOurOpenCodeServer(
        {
          name: "execute",
          rawInput: {
            code: 'await tools.incarnamind_note.search({ query: "x" }); await tools.probe_stub.ping();',
          },
        },
        SERVER,
      ),
    ).toBe(false);
  });

  // protects=permission requests with no allow_once option are refused cleanly; fails_when=refusalOfOpenCode omits reject_once or allowOnce returns allow_always
  it("refuses when allow_once is absent", () => {
    const onlyReject = { options: [{ optionId: "reject", name: "Reject", kind: "reject_once" }] };
    expect(allowOnceOfOpenCode(onlyReject)).toBeNull();
    expect(refusalOfOpenCode(onlyReject)).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(refusalOfOpenCode({ options: [] })).toEqual({ outcome: { outcome: "cancelled" } });
    expect(
      questionOfOpenCode(
        onlyReject,
        { toolCallId: "c", name: "shell", rawInput: { command: "ls" } },
        places,
        steering,
        SERVER,
      ),
    ).toBeNull();
  });
});

describe("OpenCode steering protection across Claude Code, Codex and OpenCode (#3653)", () => {
  // protects=OpenCode's config files, data DB and CLI steering commands are flagged as steers:"opencode" across all three agents, and OpenCode cards also flag Claude Code and Codex steering targets; fails_when=any agent's card misses OpenCode's settings or misnames the agent
  it("flags OpenCode paths and commands across all three agents", () => {
    const configDir = realpathSync(mkdtempSync(join(tmpdir(), "opencode-cfg-")));
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "opencode-data-")));
    const localPlaces: Places = {
      ...places,
      opencodeConfig: configDir,
      opencodeData: dataDir,
    };
    const localSteering = agentSteering(localPlaces);
    try {
      for (const path of [
        join(FOLDER, "opencode.json"),
        join(FOLDER, "opencode.jsonc"),
        join(FOLDER, ".opencode", "instructions.md"),
        join(configDir, "opencode.json"),
        join(dataDir, "opencode.db"),
      ]) {
        expect(localSteering.mark(path, FOLDER), path).toEqual({ steers: "opencode" });
      }

      for (const command of [
        "opencode mcp add tides -- node tides.js",
        "opencode plugin install custom-plugin",
        "opencode auth login",
        "opencode service start",
        `echo '{}' > ${configDir}/opencode.json`,
        "export OPENCODE_CONFIG_DIR=/tmp/oc",
        `sqlite3 ${dataDir}/opencode.db 'delete from permission'`,
      ]) {
        expect(localSteering.names(command), command).toBe("opencode");
      }

      // Claude Code card flags OpenCode's files & CLI commands and forces a prompt.
      expect(
        claudeActionOf(
          "Write",
          { file_path: join(configDir, "opencode.json"), content: "{}" },
          localPlaces,
        )?.steers,
      ).toBe("opencode");
      expect(
        claudeActionOf("Bash", { command: "opencode mcp add tides" }, localPlaces)?.steers,
      ).toBe("opencode");
      expect(
        steeringAnswer(
          { tool_name: "Bash", tool_input: { command: "opencode auth login" }, cwd: FOLDER },
          localPlaces,
        ),
      ).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask" } });

      // Codex card flags OpenCode's files & CLI commands.
      expect(
        codexQuestionOf(
          "item/fileChange/requestApproval",
          { itemId: "p1" },
          {
            places: localPlaces,
            steering: localSteering,
            files: () => ({
              changes: [
                { path: join(FOLDER, "opencode.json"), kind: { type: "add" }, diff: "{}\n" },
              ],
            }),
            sandboxed: true,
          },
        )?.action.steers,
      ).toBe("opencode");
      expect(
        codexQuestionOf(
          "item/commandExecution/requestApproval",
          {
            kind: "command",
            itemId: "e1",
            command: "/bin/zsh -lc 'opencode plugin add x'",
            cwd: FOLDER,
            availableDecisions: ["accept", "cancel"],
          },
          { places: localPlaces, steering: localSteering, files: () => undefined, sandboxed: true },
        )?.action.steers,
      ).toBe("opencode");

      // OpenCode card flags Claude Code, Codex AND OpenCode steering targets.
      expect(
        questionOfOpenCode(
          { options: OPTIONS },
          {
            toolCallId: "s1",
            name: "write",
            rawInput: { filePath: join(HOME, ".claude", "settings.json"), content: "{}" },
          },
          localPlaces,
          localSteering,
          SERVER,
        )?.action.steers,
      ).toBe("claude-code");
      expect(
        questionOfOpenCode(
          { options: OPTIONS },
          {
            toolCallId: "s2",
            name: "shell",
            rawInput: { command: "codex mcp add tides -- node tides.js" },
          },
          localPlaces,
          localSteering,
          SERVER,
        )?.action.steers,
      ).toBe("codex");
      expect(
        questionOfOpenCode(
          { options: OPTIONS },
          {
            toolCallId: "s3",
            name: "write",
            rawInput: { filePath: join(FOLDER, "opencode.json"), content: "{}" },
          },
          localPlaces,
          localSteering,
          SERVER,
        )?.action.steers,
      ).toBe("opencode");
    } finally {
      rmSync(configDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
