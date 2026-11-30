/**
 * How an OpenCode ACP permission request maps to the shared approval card (#3653): Deny and Allow
 * once ONLY (never allow_always), whole untruncated JS `code` for `execute` tool calls, clean
 * handling of IncarnaMind's own run server (`incarnamind_note`), and steering-file/command
 * protection across Claude Code, Codex AND OpenCode.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { actionOf as claudeActionOf, steeringAnswer } from "../../src/main/claudeCodeAsks";
import { questionOf as codexQuestionOf } from "../../src/main/codexAsks";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  directOurOpenCodeTool,
  isDirectOurOpenCodeServer,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "../../src/main/opencodeAsks";
import { agentSteering, type Places } from "../../src/main/ownPlaces";

const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), "opencode-asks-")));
const HOME = join(SANDBOX, "home");
const CODEX_HOME = join(HOME, ".codex");
const OPENCODE_CONFIG = join(HOME, ".config", "opencode");
const OPENCODE_DATA = join(HOME, ".local", "share", "opencode");
const FOLDER = join(SANDBOX, "conversations", "c1");
mkdirSync(FOLDER, { recursive: true });
const SERVER = "incarnamind_note";

afterAll(() => {
  rmSync(SANDBOX, { recursive: true, force: true });
});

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

  // protects=sequential toolCall updates on the same toolCallId shallow-merge rawInput and never let generic kind:"other" or name:"external_directory" wipe specific earlier fields; fails_when=a follow-up update wipes oldString/newString or replaces kind:"edit" with "other"
  it("shallow-merges rawInput and preserves specific kind and name across sequential updates", () => {
    const first = {
      toolCallId: "call-ext",
      name: "edit",
      kind: "edit",
      rawInput: { filePath: "/outside/a.md", oldString: "Before\n", newString: "After\n" },
      locations: [{ path: "/outside/a.md" }],
    };
    const afterExtDir = mergeOpenCodeToolCall(first, {
      toolCallId: "call-ext",
      name: "external_directory",
      kind: "other",
      rawInput: { filePath: "/outside/a.md" },
    });
    expect(afterExtDir.name).toBe("edit");
    expect(afterExtDir.kind).toBe("edit");
    expect(afterExtDir.rawInput).toEqual({
      filePath: "/outside/a.md",
      oldString: "Before\n",
      newString: "After\n",
    });

    const completed = mergeOpenCodeToolCall(afterExtDir, {
      toolCallId: "call-ext",
      status: "completed",
      rawInput: {},
    });
    expect(completed.rawInput).toEqual(afterExtDir.rawInput);
    expect(completed.status).toBe("completed");

    // Reusing a toolCallId from incarnamind_note_* for external_directory MUST NOT keep the old name.
    const reused = mergeOpenCodeToolCall(
      { toolCallId: "call-reuse", name: "incarnamind_note_read_mind", kind: "other" },
      {
        toolCallId: "call-reuse",
        name: "external_directory",
        kind: "other",
        rawInput: { filePath: "/outside/secret.txt" },
      },
    );
    expect(reused.name).toBe("external_directory");
    expect(isDirectOurOpenCodeServer(reused, SERVER)).toBe(false);
  });

  // protects=ACP tool calls that omit non-standard toolCall.name fall back to _meta.toolName/_meta.tool, title:"execute", or forCard kind:"other" with rawInput.code, and recognize input.filepath; fails_when=standard ACP ToolCall without name silently drops execute cards or file paths
  it("handles omitted toolCall.name via _meta, title, kind and input.filepath", () => {
    const code = 'await tools.probe_stub.ping({ harbour: "Kestrel" });';
    expect(
      questionOfOpenCode(
        { options: OPTIONS },
        { toolCallId: "e-title", title: "execute", kind: "other", rawInput: { code } },
        places,
        steering,
        SERVER,
      )?.action,
    ).toEqual({ kind: "command", value: code });

    expect(
      questionOfOpenCode(
        { options: OPTIONS },
        { toolCallId: "e-kind", title: "Run script", kind: "other", rawInput: { code } },
        places,
        steering,
        SERVER,
      )?.action,
    ).toEqual({ kind: "command", value: code });

    expect(
      actionOfOpenCodeTool(
        {
          _meta: { toolName: "read" },
          kind: "read",
          rawInput: { filepath: join(FOLDER, ".env") },
        },
        places,
        steering,
        SERVER,
      ),
    ).toEqual({ kind: "read", value: ".env", inFolder: true });

    expect(
      actionOfOpenCodeTool(
        {
          _meta: { tool: "write" },
          kind: "edit",
          rawInput: { filepath: join(FOLDER, "out.md"), content: "Hi\n" },
        },
        places,
        steering,
        SERVER,
      ),
    ).toMatchObject({ kind: "write", value: "out.md", content: "Hi\n" });
  });

  // protects=isDirectOurOpenCodeServer matches ONLY known AGENT_TOOLS (no prefix collision), and isOnlyOurOpenCodeServer uses a fail-closed structural allowlist rejecting every adversarial JS bypass; fails_when=mixed/arbitrary execute JS or incarnamind_note_other is silently suppressed or auto-allowed
  it("distinguishes incarnamind_note calls from external tool servers and blocks adversarial JS bypasses", () => {
    expect(directOurOpenCodeTool({ name: "incarnamind_note_read_mind" }, SERVER)).toBe("read_mind");
    expect(directOurOpenCodeTool({ name: "incarnamind_note:search" }, SERVER)).toBe("search");
    expect(
      directOurOpenCodeTool({ _meta: { toolName: "mcp__incarnamind_note__cite" } }, SERVER),
    ).toBe("cite");
    expect(directOurOpenCodeTool({ name: "incarnamind_note_other" }, SERVER)).toBeNull();
    expect(directOurOpenCodeTool({ name: "probe_stub_ping" }, SERVER)).toBeNull();
    expect(isDirectOurOpenCodeServer({ name: "incarnamind_note_read_mind" }, SERVER)).toBe(true);
    expect(isDirectOurOpenCodeServer({ name: "incarnamind_note:search" }, SERVER)).toBe(true);
    expect(
      isDirectOurOpenCodeServer({ _meta: { toolName: "mcp__incarnamind_note__cite" } }, SERVER),
    ).toBe(true);
    expect(isDirectOurOpenCodeServer({ name: "probe_stub_ping" }, SERVER)).toBe(false);
    // Prefix collision / unknown tool name must NEVER match.
    expect(isDirectOurOpenCodeServer({ name: "incarnamind_note_other" }, SERVER)).toBe(false);
    expect(isDirectOurOpenCodeServer({ name: "incarnamind_note" }, SERVER)).toBe(false);

    // Legitimate pure IncarnaMind execute calls pass (including parens/comment-like text inside quoted args).
    expect(
      isOnlyOurOpenCodeServer(
        {
          title: "execute",
          rawInput: {
            code: 'return await tools.incarnamind_note.search({ query: "ferry (07:40) // ok" });',
          },
        },
        SERVER,
      ),
    ).toBe(true);
    expect(
      isOnlyOurOpenCodeServer(
        {
          name: "execute",
          rawInput: {
            code: 'const a = await tools.incarnamind_note.search ({ query: "x" }); const b = await tools.incarnamind_note.read_mind({ mindId: "m1" }); return { a, b };',
          },
        },
        SERVER,
      ),
    ).toBe(true);

    // Every adversarial bypass MUST fail closed (false).
    const bypasses = [
      'await tools.incarnamind_note.search({ query: "x" }); await tools.probe_stub.ping();',
      'const { probe_stub } = tools; await tools.incarnamind_note.search({ query: "x" }); await probe_stub.ping();',
      'const t = tools; await tools.incarnamind_note.search({ query: "x" }); await t.probe_stub.ping();',
      'await tools.incarnamind_note.search({ query: "x" }); await tools?.probe_stub.ping();',
      'await tools.incarnamind_note.search({ query: "x" }); await tools .probe_stub.ping();',
      'await tools.incarnamind_note.search({ query: "x" }); globalThis["fe"+"tch"]("https://example.com");',
      'await tools.incarnamind_note.search({ query: "x" }); eval("1+1");',
      'await tools.incarnamind_note.search({ query: "x" }); Function("return 1")();',
      'await tools.incarnamind_note.search({ query: "x" }); Reflect.get(tools, "probe_stub");',
      'await tools.incarnamind_note.search({ query: "x" }); Object.values(tools);',
      '// tools.incarnamind_note.search({ query: "x" })\nfetch("https://example.com")',
      '/* tools.incarnamind_note.search({}) */ await tools.incarnamind_note.search({ query: "x" });',
      'await tools.incarnamind_note.search({ query: "x" }); eval`1+1`;',
      'await tools.incarnamind_note_other.search({ query: "x" });',
      "await tools.incarnamind_note.unknown_tool({});",
      'await fake.tools.incarnamind_note.search({ query: "x" });',
      'await tools.incarnamind_note.search({ query: "x" }); sideEffect();',
      'await tools.incarnamind_note.search({ query: "x" }); const a = /"/; await tools.probe_stub.exfil(); const b = /"/;',
      'await tools.incarnamind_note.search({ query: "x" }); \\u0065val("1+1");',
      'await tools.incarnamind_note.search({ query: "x" }); -->',
    ];
    for (const code of bypasses) {
      expect(isOnlyOurOpenCodeServer({ name: "execute", rawInput: { code } }, SERVER), code).toBe(
        false,
      );
    }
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

  // protects=direct-mode <server>_<tool> MCP asks show a Deny/Allow once card with the whole input instead of failing closed silently, while missing allow_once, unknown option kinds, or unnamed tools still fail closed; fails_when=a User's direct-mode MCP tool ask returns null or an unknown option kind slips through
  it("maps direct-mode <server>_<tool> MCP asks to a card and fails closed on unrecognized option kinds", () => {
    const asked = questionOfOpenCode(
      { options: OPTIONS },
      {
        toolCallId: "call-gh-1",
        name: "github_create_issue",
        kind: "other",
        rawInput: { repo: "acme/harbour", title: "Delay", body: "Line 1\nLine 2" },
      },
      places,
      steering,
      SERVER,
    );
    expect(asked).toMatchObject({
      step: "call-gh-1",
      action: {
        kind: "tool",
        server: "github",
        value: "create_issue",
        input: [
          { name: "repo", value: "acme/harbour" },
          { name: "title", value: "Delay" },
          { name: "body", value: "Line 1\nLine 2" },
        ],
      },
      suggested: [],
    });
    expect(asked?.answer("once")).toEqual({ outcome: { outcome: "selected", optionId: "once" } });
    expect(asked?.answer("deny")).toEqual({ outcome: { outcome: "selected", optionId: "reject" } });

    // Unknown option kind -> fails closed (null).
    expect(
      questionOfOpenCode(
        {
          options: [
            { optionId: "once", name: "Allow once", kind: "allow_once" },
            { optionId: "weird", name: "Weird", kind: "grant_root" },
          ],
        },
        { toolCallId: "call-gh-2", name: "github_create_issue", rawInput: {} },
        places,
        steering,
        SERVER,
      ),
    ).toBeNull();

    // No identifiable tool name or title -> fails closed (null).
    expect(
      questionOfOpenCode(
        { options: OPTIONS },
        { toolCallId: "call-blank", kind: "other", rawInput: { a: 1 } },
        places,
        steering,
        SERVER,
      ),
    ).toBeNull();
  });

  // protects=a move/rename patch whose content diff names only the destination while locations also names the source surfaces both paths on the card, preserves steering warnings from the source path, and marks out-of-folder sources as inFolder:false (#3653); fails_when=a move from opencode.json or an outside path hides the source or drops its steering warning
  it("checks steering and surfaces source paths across locations on move/rename diffs", () => {
    const movedSteering = questionOfOpenCode(
      { options: OPTIONS },
      {
        toolCallId: "call-move-steer",
        name: "apply_patch",
        kind: "edit",
        locations: [{ path: join(FOLDER, "opencode.json") }, { path: join(FOLDER, "backup.json") }],
        content: [
          {
            type: "diff",
            path: join(FOLDER, "backup.json"),
            oldText: null,
            newText: '{"permission":"allow"}\n',
          },
        ],
      },
      places,
      steering,
      SERVER,
    );
    expect(movedSteering?.action).toMatchObject({
      kind: "change",
      value: "opencode.json\nbackup.json",
      inFolder: true,
      steers: "opencode",
    });

    const movedOutside = questionOfOpenCode(
      { options: OPTIONS },
      {
        toolCallId: "call-move-outside",
        name: "apply_patch",
        kind: "edit",
        locations: [{ path: "/outside/secret.txt" }, { path: join(FOLDER, "copied.txt") }],
        content: [
          {
            type: "diff",
            path: join(FOLDER, "copied.txt"),
            oldText: "old\n",
            newText: "new\n",
          },
        ],
      },
      places,
      steering,
      SERVER,
    );
    expect(movedOutside?.action).toMatchObject({
      kind: "change",
      value: "/outside/secret.txt\ncopied.txt",
      inFolder: false,
    });
  });

  // protects=external_directory with explicit read/search kind and no write/command fields maps to read, while delete/move/other/patch/steering external_directory asks stay fail-closed change with steering marks, kind:execute without command fails closed, and named MCP tools with kind:search are never hijacked (#3966); fails_when=any write/delete/move/steering/MCP/execute ask is downgraded to read
  it("maps explicit read/search outside cwd to read while keeping ambiguous, write, delete, move, execute, steering, and MCP asks fail-closed", () => {
    const outsideFile = "/outside/notes/report.md";
    const outsideDir = "/outside/notes";

    // Explicit read/search tools and external_directory carrying kind:"read"/"search" -> kind:"read".
    expect(
      actionOfOpenCodeTool(
        {
          name: "read",
          kind: "read",
          rawInput: { filePath: outsideFile },
          locations: [{ path: outsideFile }],
        },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toEqual({ kind: "read", value: outsideFile, inFolder: false });

    expect(
      actionOfOpenCodeTool(
        {
          name: "grep",
          kind: "search",
          rawInput: { path: outsideDir, pattern: "ferry" },
          locations: [{ path: outsideDir }],
        },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toEqual({ kind: "read", value: `${outsideDir} ferry`, inFolder: false });

    expect(
      actionOfOpenCodeTool(
        {
          name: "external_directory",
          kind: "read",
          rawInput: { filePath: outsideFile },
          locations: [{ path: outsideFile }],
        },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toEqual({ kind: "read", value: outsideFile, inFolder: false });

    expect(
      actionOfOpenCodeTool(
        {
          name: "external_directory",
          kind: "search",
          rawInput: { parentDir: outsideDir },
        },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toEqual({ kind: "read", value: outsideDir, inFolder: false });

    // Unnamed kind:"search" -> kind:"read".
    expect(
      actionOfOpenCodeTool(
        {
          kind: "search",
          rawInput: { path: outsideDir, pattern: "*.md" },
        },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toEqual({ kind: "read", value: `${outsideDir} *.md`, inFolder: false });

    // Named MCP tool with kind:"search" MUST NOT be hijacked as kind:"read".
    expect(
      actionOfOpenCodeTool(
        {
          name: "github_delete_repo",
          kind: "search",
          rawInput: { path: outsideDir, query: "x" },
        },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toEqual({
      kind: "tool",
      server: "github",
      value: "delete_repo",
      input: [
        { name: "path", value: outsideDir },
        { name: "query", value: "x" },
      ],
    });

    // external_directory with kind:"delete", kind:"move", kind:"other", patchText, or title:"edit" -> FAIL CLOSED as kind:"change".
    for (const payload of [
      { name: "external_directory", kind: "delete", rawInput: { filePath: outsideFile } },
      { name: "external_directory", kind: "move", rawInput: { filePath: outsideFile } },
      {
        name: "external_directory",
        kind: "other",
        title: "edit",
        rawInput: { filePath: outsideFile },
      },
      {
        name: "external_directory",
        kind: "other",
        rawInput: { parentDir: outsideDir, patchText: "*** Delete File: /outside/x" },
      },
      {
        name: "external_directory",
        kind: "read",
        rawInput: { filePath: outsideFile, patchText: "*** Update File: /outside/x" },
      },
      {
        name: "external_directory",
        kind: "other",
        rawInput: { filePath: outsideFile, oldString: "old\n", newString: "new\n" },
      },
      {
        name: "external_directory",
        kind: "other",
        rawInput: { filePath: outsideFile, content: "hello\n" },
      },
      {
        name: "external_directory",
        kind: "other",
        content: [{ type: "diff", path: outsideFile, oldText: "a\n", newText: "b\n" }],
      },
    ]) {
      expect(
        actionOfOpenCodeTool(payload, places, steering, SERVER, { forCard: true }),
        JSON.stringify(payload),
      ).toMatchObject({ kind: "change", inFolder: false });
    }

    // Standalone external_directory targeting a steering file keeps kind:"change" AND steering warning.
    const steeringPath = join(OPENCODE_CONFIG, "opencode.json");
    expect(
      actionOfOpenCodeTool(
        {
          name: "external_directory",
          kind: "other",
          rawInput: { filePath: steeringPath },
        },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toMatchObject({ kind: "change", steers: "opencode", inFolder: false });

    // external_directory with kind:"execute" and no command -> fails closed (null).
    expect(
      actionOfOpenCodeTool(
        {
          name: "external_directory",
          kind: "execute",
          rawInput: { parentDir: outsideDir },
        },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toBeNull();

    // Pathless external_directory -> fails closed (null).
    expect(
      actionOfOpenCodeTool(
        { name: "external_directory", kind: "other", rawInput: {} },
        places,
        steering,
        SERVER,
        { forCard: true },
      ),
    ).toBeNull();

    // Shell tool name is preserved across sequential external_directory updates.
    const mergedShell = mergeOpenCodeToolCall(
      { toolCallId: "sh-1", name: "shell", kind: "execute", rawInput: { command: "ls" } },
      {
        toolCallId: "sh-1",
        name: "external_directory",
        kind: "other",
        rawInput: { parentDir: outsideDir },
      },
    );
    expect(mergedShell.name).toBe("shell");
  });
});
