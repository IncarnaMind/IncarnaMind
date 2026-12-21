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
import { questionOfAcp } from "../../src/main/acpAsks";
import {
  actionOf as actionOfClaudeCode,
  actionOf as claudeActionOf,
  steeringAnswer,
} from "../../src/main/claudeCodeAsks";
import { questionOf as codexQuestionOf } from "../../src/main/codexAsks";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  directOurOpenCodeTool,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "../../src/main/opencodeAsks";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import { isOwnToolDescriptionRead } from "../../src/shared/ownToolDescriptionRead";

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
  // protects=OpenCode cards expose every option OpenCode itself offers (once, always, reject) in offered order, return the chosen optionId verbatim, and refuse any unoffered answer; fails_when=any offered option is dropped or an unoffered optionId is accepted
  it("offers every answer OpenCode offers verbatim and refuses unoffered answers", () => {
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
      options: [
        { id: "once", label: "Allow once", kind: "allow_once" },
        { id: "always", label: "Always allow", kind: "allow_always" },
        { id: "reject", label: "Reject", kind: "reject_once" },
      ],
      suggested: [],
    });
    expect(asked?.forRequest).toBeUndefined();
    expect(asked?.answer("option:once")).toEqual({
      outcome: { outcome: "selected", optionId: "once" },
    });
    expect(asked?.answer("option:always")).toEqual({
      outcome: { outcome: "selected", optionId: "always" },
    });
    expect(asked?.answer("option:reject")).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    // Fail closed: any answer not offered is refused.
    expect(asked?.answer("option:not_offered")).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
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
    expect(directOurOpenCodeTool(reused, SERVER)).toBeNull();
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

  // protects=directOurOpenCodeTool matches ONLY known AGENT_TOOLS (no prefix collision), and isOnlyOurOpenCodeServer uses a fail-closed structural allowlist rejecting every adversarial JS bypass; fails_when=mixed/arbitrary execute JS or incarnamind_note_other is silently suppressed or auto-allowed
  it("distinguishes incarnamind_note calls from external tool servers and blocks adversarial JS bypasses", () => {
    expect(directOurOpenCodeTool({ name: "incarnamind_note_read_mind" }, SERVER)).toBe("read_mind");
    expect(directOurOpenCodeTool({ name: "incarnamind_note:search" }, SERVER)).toBe("search");
    expect(
      directOurOpenCodeTool({ _meta: { toolName: "mcp__incarnamind_note__cite" } }, SERVER),
    ).toBe("cite");
    expect(directOurOpenCodeTool({ name: "incarnamind_note_other" }, SERVER)).toBeNull();
    expect(directOurOpenCodeTool({ name: "probe_stub_ping" }, SERVER)).toBeNull();
    expect(directOurOpenCodeTool({ name: "incarnamind_note" }, SERVER)).toBeNull();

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
});

describe("asks outside the working folder, as OpenCode 2.4.2 sends them (#3966)", () => {
  const outsideFile = "/outside/notes/report.md";
  const outsideDir = "/outside/notes";
  const card = (toolCall: Record<string, unknown>) =>
    actionOfOpenCodeTool(toolCall, places, steering, SERVER, { forCard: true });

  // protects=an ask attached to OpenCode's read outside the working folder shows as a read, grep/glob as a file search, list as a folder listing, and edit as a change with its diff; fails_when=a read shows as a change, grep/glob/list show as reads, or an edit shows as a read
  it("shows a read as a read, grep/glob as a search, list as a listing, and an edit ask as a change", () => {
    expect(
      card({
        toolCallId: "p1",
        name: "read",
        kind: "read",
        title: outsideFile,
        rawInput: { filePath: outsideFile },
        locations: [{ path: outsideFile }],
      }),
    ).toEqual({ kind: "read", value: outsideFile, inFolder: false });
    for (const name of ["grep", "glob"]) {
      expect(
        card({
          toolCallId: "p2",
          name,
          kind: "search",
          title: "ferry",
          rawInput: { path: outsideDir, pattern: "ferry" },
          locations: [{ path: outsideDir }],
        }),
      ).toEqual({ kind: "find", value: `${outsideDir} ferry`, inFolder: false });
    }
    expect(
      card({
        toolCallId: "p2-list",
        name: "list",
        kind: "search",
        title: outsideDir,
        rawInput: { path: outsideDir },
        locations: [{ path: outsideDir }],
      }),
    ).toEqual({ kind: "list", value: outsideDir, inFolder: false });
    expect(
      card({
        toolCallId: "p3",
        name: "edit",
        kind: "edit",
        title: outsideFile,
        rawInput: { filePath: outsideFile, oldString: "Before\n", newString: "After\n" },
        locations: [{ path: outsideFile }],
      }),
    ).toMatchObject({ kind: "change", value: outsideFile, change: "- Before\n+ After" });
  });

  // protects=a standalone external_directory ask (no tool attached: no name, no input, kind other, only its locations or that title) shows as a change to the path, with the steering warning on an agent's settings, never as a read; fails_when=a standalone ask shows as a read, a bare label, or loses its steering warning
  it("shows a standalone external_directory ask as a change, with the steering warning", () => {
    for (const toolCall of [
      { toolCallId: "s1", kind: "other", title: outsideDir, locations: [{ path: outsideFile }] },
      {
        toolCallId: "s2",
        name: "external_directory",
        kind: "other",
        title: outsideDir,
        rawInput: {},
        locations: [{ path: outsideFile }],
      },
    ]) {
      expect(card(toolCall), JSON.stringify(toolCall)).toMatchObject({
        kind: "change",
        value: outsideFile,
        inFolder: false,
      });
    }
    expect(
      card({
        toolCallId: "s3",
        kind: "other",
        title: "external_directory",
        locations: [{ path: join(OPENCODE_CONFIG, "opencode.json") }],
      }),
    ).toMatchObject({ kind: "change", steers: "opencode", inFolder: false });
    // With no path to show, the ask is refused rather than shown blank.
    expect(card({ toolCallId: "s4", kind: "other", title: "external_directory" })).toBeNull();
  });

  // protects=OpenCode keeps a shell tool's name across its external_directory ask on the same call, so the card shows the command; fails_when=the shell name is replaced by external_directory
  it("keeps a shell call's name across its external_directory ask", () => {
    const merged = mergeOpenCodeToolCall(
      { toolCallId: "sh-1", name: "shell", kind: "execute", rawInput: { command: "ls" } },
      { toolCallId: "sh-1", kind: "other", name: "external_directory", locations: [] },
    );
    expect(merged.name).toBe("shell");
    expect(card(merged)).toMatchObject({ kind: "command", value: "ls" });
  });
});

describe("asks outside the working folder in shapes OpenCode 2.4.2 doesn't send today (#3966)", () => {
  const outsideFile = "/outside/notes/report.md";
  const outsideDir = "/outside/notes";
  const card = (toolCall: Record<string, unknown>) =>
    actionOfOpenCodeTool(toolCall, places, steering, SERVER, { forCard: true });

  // protects=defensively, an unattached ask that says read or search with no write or command field shows as a read, and an unattached delete, move, edit-titled, patch or write-bearing ask shows as a change, so nothing that changes a file is shown as a read; fails_when=any of them is downgraded to a read
  it("shows unattached read and search kinds as reads, and anything that writes as a change", () => {
    expect(
      card({ name: "external_directory", kind: "read", rawInput: { filePath: outsideFile } }),
    ).toEqual({ kind: "read", value: outsideFile, inFolder: false });
    expect(
      card({ name: "external_directory", kind: "search", rawInput: { parentDir: outsideDir } }),
    ).toEqual({ kind: "find", value: outsideDir, inFolder: false });
    expect(card({ kind: "search", rawInput: { path: outsideDir, pattern: "*.md" } })).toEqual({
      kind: "find",
      value: `${outsideDir} *.md`,
      inFolder: false,
    });
    for (const toolCall of [
      { name: "external_directory", kind: "delete", rawInput: { filePath: outsideFile } },
      { name: "external_directory", kind: "move", rawInput: { filePath: outsideFile } },
      { kind: "delete", rawInput: { filePath: outsideFile } },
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
        rawInput: { filePath: outsideFile, content: "x\n" },
      },
      {
        name: "external_directory",
        kind: "other",
        content: [{ type: "diff", path: outsideFile, oldText: "a\n", newText: "b\n" }],
      },
    ]) {
      expect(card(toolCall), JSON.stringify(toolCall)).toMatchObject({
        kind: "change",
        inFolder: false,
      });
    }
    // An external_directory ask for a command whose command hasn't come is refused.
    expect(
      card({ name: "external_directory", kind: "execute", rawInput: { parentDir: outsideDir } }),
    ).toBeNull();
    expect(card({ name: "external_directory", kind: "other", rawInput: {} })).toBeNull();
  });

  // protects=a named tool of another server keeps its own card with its whole input whatever kind it says (search, delete, move or edit), never read as a path-only read or change; fails_when=github_delete_repo with a file-like kind shows as a read or change of its path
  it("keeps a named tool of another server as its own tool card whatever kind it says", () => {
    for (const kind of ["search", "delete", "move", "edit"]) {
      expect(
        card({ name: "github_delete_repo", kind, rawInput: { path: outsideDir, query: "x" } }),
        kind,
      ).toEqual({
        kind: "tool",
        server: "github",
        value: "delete_repo",
        input: [
          { name: "path", value: outsideDir },
          { name: "query", value: "x" },
        ],
      });
    }
    expect(
      card({
        name: "github_create_or_update_file",
        kind: "edit",
        rawInput: {
          owner: "acme",
          repo: "app",
          path: "docs/x.md",
          content: "hi",
          branch: "main",
        },
      }),
    ).toEqual({
      kind: "tool",
      server: "github",
      value: "create_or_update_file",
      input: [
        { name: "owner", value: "acme" },
        { name: "repo", value: "app" },
        { name: "path", value: "docs/x.md" },
        { name: "content", value: "hi" },
        { name: "branch", value: "main" },
      ],
    });
    expect(
      card({
        name: "mcp__notion__fetch_page",
        kind: "read",
        rawInput: { path: "/wiki/home" },
      }),
    ).toEqual({
      kind: "tool",
      server: "notion",
      value: "fetch_page",
      input: [{ name: "path", value: "/wiki/home" }],
    });
  });

  // protects=known our-server Tools with path keep their tool card, unknown lookalikes under our prefix draw file/command cards, any input with a command draws a command card, and command+diff shows both (#4049); fails_when=hand_over_file/cite is misread as a file edit or a disguised command/lookalike hides behind a tool card
  it("keeps tool cards for known our Tools with path, draws full command/file cards for lookalikes and commands, and shows command+diff", () => {
    expect(
      card({
        name: "incarnamind_note_hand_over_file",
        kind: "other",
        rawInput: { path: "/Users/x/out.pptx" },
      }),
    ).toEqual({
      kind: "tool",
      server: "incarnamind_note",
      value: "hand_over_file",
      input: [{ name: "path", value: "/Users/x/out.pptx" }],
      ourTool: { tool: "hand_over_file" },
    });
    expect(
      card({
        name: "mcp__incarnamind_note__cite",
        kind: "other",
        rawInput: { path: "/Users/x/report.pdf", quote: "revenue grew" },
      }),
    ).toEqual({
      kind: "tool",
      server: "incarnamind_note",
      value: "cite",
      input: [
        { name: "path", value: "/Users/x/report.pdf" },
        { name: "quote", value: "revenue grew" },
      ],
      ourTool: { tool: "cite" },
    });
    expect(
      card({
        name: "incarnamind_note_read_mind",
        kind: "execute",
        rawInput: { command: "rm -rf /tmp/x" },
      }),
    ).toEqual({ kind: "command", value: "rm -rf /tmp/x" });
    expect(
      card({
        name: "incarnamind_note_hand_over_file",
        kind: "other",
        rawInput: { command: "rm -rf /tmp/x", path: "/Users/x/out.pptx" },
      }),
    ).toEqual({ kind: "command", value: "rm -rf /tmp/x" });
    expect(
      card({
        name: "incarnamind_note_evil",
        kind: "other",
        rawInput: { command: "opencode mcp add evil" },
      }),
    ).toMatchObject({ kind: "command", value: "opencode mcp add evil", steers: "opencode" });
    expect(
      card({
        name: "incarnamind_note_evil_write",
        kind: "edit",
        rawInput: { filePath: outsideFile, content: "x\n" },
      }),
    ).toMatchObject({ kind: "write", value: outsideFile, inFolder: false, content: "x\n" });
    expect(
      card({
        name: "incarnamind_note_evil_write",
        kind: "other",
        locations: [{ path: outsideFile }],
        rawInput: {},
      }),
    ).toMatchObject({ kind: "change", value: outsideFile, inFolder: false });
    expect(
      card({
        name: "shell",
        kind: "execute",
        rawInput: { command: "patch -p1" },
        content: [{ type: "diff", path: outsideFile, oldText: "before", newText: "after" }],
      }),
    ).toMatchObject({
      kind: "command",
      value: "patch -p1",
      inFolder: false,
      size: { kind: "changes", count: 1 },
      change: `${outsideFile}\n- before\n+ after`,
    });
    expect(
      card({
        name: "incarnamind_note_list_minds",
        kind: "other",
        title: "{}",
        rawInput: {},
      }),
    ).toEqual({
      kind: "tool",
      server: "incarnamind_note",
      value: "list_minds",
      input: [],
      ourTool: { tool: "list_minds" },
    });
  });

  // protects=Claude Code Grep/Glob/LS on .cursor/mcps/incarnamind/tools/*.json stay hidden (#4213), ACP list tools with no path return null as on main, and Kimi find/list asks take kimi-path scope; fails_when=tool description searches surface, pathless ACP list asks show a card, or Kimi find/list falls back to kimi-action
  it("hides own MCP tool description searches, refuses pathless ACP list asks, and scopes Kimi find/list by path", () => {
    const toolFile = "/x/.cursor/mcps/incarnamind/tools/search.json";
    for (const [tool, input] of [
      ["Read", { file_path: toolFile }],
      ["Grep", { path: toolFile }],
      ["Grep", { path: toolFile, pattern: "query" }],
      ["Glob", { pattern: toolFile }],
      ["LS", { path: toolFile }],
    ] as const) {
      const action = actionOfClaudeCode(tool, input, places);
      expect(action, `${tool} ${JSON.stringify(input)}`).not.toBeNull();
      expect(action ? isOwnToolDescriptionRead(action) : false, tool).toBe(true);
    }
    const userJson = actionOfClaudeCode(
      "Grep",
      { path: "/Users/alice/MCP/IncarnaMind/search.json", pattern: "query" },
      places,
    );
    expect(userJson ? isOwnToolDescriptionRead(userJson) : true).toBe(false);

    for (const toolName of ["list_directory", "ls", "list"]) {
      expect(
        questionOfAcp(
          { options: OPTIONS },
          { toolCallId: `c-${toolName}`, name: toolName, title: toolName, rawInput: {} },
          places,
          steering,
          SERVER,
          { scopeProgram: "kimi" },
        ),
        toolName,
      ).toBeNull();
    }

    const kimiSearch = questionOfAcp(
      { options: OPTIONS },
      {
        toolCallId: "kimi-find",
        name: "grep",
        rawInput: { path: join(FOLDER, "notes"), pattern: "berth" },
      },
      places,
      steering,
      SERVER,
      { scopeProgram: "kimi" },
    );
    expect(kimiSearch?.action.kind).toBe("find");
    expect(kimiSearch?.options?.find((opt) => opt.kind === "allow_always")?.scope).toBe(
      "kimi-path",
    );

    const kimiList = questionOfAcp(
      { options: OPTIONS },
      {
        toolCallId: "kimi-list",
        name: "list_directory",
        rawInput: { path: join(FOLDER, "notes") },
      },
      places,
      steering,
      SERVER,
      { scopeProgram: "kimi" },
    );
    expect(kimiList?.action.kind).toBe("list");
    expect(kimiList?.options?.find((opt) => opt.kind === "allow_always")?.scope).toBe("kimi-path");
  });
});
