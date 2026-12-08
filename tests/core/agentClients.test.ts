/**
 * The agents in wide use, each given what its own documentation takes (#3374): the exact line it
 * runs, the settings pasted into its screen, or the entry in its settings file, cited beside each
 * agent in src/core/agents/clients.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentLaunch } from "../../src/core";
import {
  AGENT_CLIENT_DEFINITIONS,
  asksOutsideNote,
  clientDefinition,
  clientWaitsForToolsListed,
  codexTable,
  isCommandInstalled,
  isCommandLineProgram,
  isInexactNumber,
  isInstalled,
  isNoteConversationClient,
  NOTE_CONVERSATION_CLIENTS,
  promptLinkFor,
  serverEntry,
  withCodexTable,
  withMcpServersEntry,
  writtenCommand,
  writtenEntry,
} from "../../src/core/agents/clients";
import { HOSTED_CLIENTS } from "../../src/core/agents/index";
import { AGENT_CLIENT_IDS } from "../../src/core/api";

const LAUNCH: AgentLaunch = {
  command: "/Applications/IncarnaMind.app/Contents/MacOS/IncarnaMind",
  args: ["/Applications/IncarnaMind.app/Contents/Resources/app.asar/out/main/agentShim.js"],
  env: {
    ELECTRON_RUN_AS_NODE: "1",
    INCARNAMIND_AGENT_SOCKET: "/Users/ada/Library/Application Support/IncarnaMind/agents.sock",
    INCARNAMIND_AGENT_TOKEN: "k3y",
  },
};
const SERVER = `${LAUNCH.command} ${LAUNCH.args[0]}`;
const ENV = [
  "ELECTRON_RUN_AS_NODE=1",
  "'INCARNAMIND_AGENT_SOCKET=/Users/ada/Library/Application Support/IncarnaMind/agents.sock'",
  "INCARNAMIND_AGENT_TOKEN=k3y",
];
const flags = (flag: string) => ENV.map((each) => `${flag} ${each}`).join(" ");
const entry = { command: LAUNCH.command, args: LAUNCH.args, env: LAUNCH.env };

const definition = (id: string) => {
  const found = clientDefinition(id);
  if (!found) throw new Error(`No agent ${id}.`);
  return found;
};

describe("the agents IncarnaMind is set up in", () => {
  // protects=each agent is set up the way it says; fails_when=an agent listed with a line has none, a file agent writes no file, or the list and its ids drift apart
  it("gives every agent what its kind of setup needs, and lists each id once", () => {
    expect(AGENT_CLIENT_DEFINITIONS.map((each) => each.id)).toEqual([...AGENT_CLIENT_IDS]);
    for (const client of AGENT_CLIENT_DEFINITIONS) {
      // A line is a "command" agent's setup, and what a "file" agent is given when its file can't be written.
      if (client.setup === "command") expect(client.command, client.id).toBeDefined();
      else if (client.command) expect(client.setup, client.id).toBe("file");
      expect(client.setup === "link", client.id).toBe(client.link !== undefined);
      expect(client.setup === "file", client.id).toBe((client.files?.length ?? 0) > 0);
    }
    expect(AGENT_CLIENT_DEFINITIONS.at(-1)?.id).toBe("other");
  });

  // protects=the line the User runs adds IncarnaMind in each agent, for every project, its key and socket included; fails_when=a line differs from the form the agent's documentation gives, misses a variable, or adds it to one project only
  it.each([
    ["claude-code", `claude mcp add --scope user incarnamind ${flags("--env")} -- ${SERVER}`],
    ["opencode", `opencode mcp add incarnamind --global ${flags("--env")} -- ${SERVER}`],
    [
      "openclaw",
      `openclaw mcp add incarnamind --command ${LAUNCH.command} --arg ${LAUNCH.args[0]} ${flags("--env")} --no-probe`,
    ],
    ["gemini-cli", `gemini mcp add -s user ${flags("-e")} incarnamind ${SERVER}`],
    ["qwen-code", `qwen mcp add --scope user ${flags("-e")} incarnamind ${SERVER}`],
  ])("gives %s its own line", (id, line) => {
    expect(definition(id).command?.(LAUNCH, "darwin")).toBe(line);
  });

  // protects=a line works in PowerShell too; fails_when=a word is left unquoted for Windows
  it("quotes each word of a line for PowerShell on Windows", () => {
    const windows: AgentLaunch = {
      command: "C:\\Users\\Ada Lovelace\\AppData\\Local\\Programs\\IncarnaMind\\IncarnaMind.exe",
      args: ["C:\\Program Files\\IncarnaMind\\agentShim.js"],
      env: { INCARNAMIND_AGENT_TOKEN: "k3y" },
    };
    expect(definition("gemini-cli").command?.(windows, "win32")).toBe(
      `gemini mcp add -s user -e "INCARNAMIND_AGENT_TOKEN=k3y" incarnamind "${windows.command}" "${windows.args[0]}"`,
    );
  });

  // protects=what the User pastes is what the agent's own screen takes; fails_when=Zed is given the settings file's wrapper, or CodeBuddy and MiniMax Code lose the type their form asks for
  it("gives each agent that takes pasted settings the form its screen takes", () => {
    const pasted = (id: string) => JSON.parse(definition(id).pasted?.(LAUNCH) ?? "null");
    expect(pasted("zed")).toEqual({ incarnamind: entry });
    for (const id of ["codebuddy", "minimax-code"]) {
      expect(pasted(id)).toEqual({ mcpServers: { incarnamind: { type: "stdio", ...entry } } });
    }
    for (const id of ["devin", "trae", "qoder", "kilo-code", "other"]) {
      expect(definition(id).setup, id).toBe("manual");
      expect(definition(id).pasted, id).toBeUndefined();
    }
  });

  // protects=IncarnaMind writes only the files each agent's documentation gives, in the shape it reads, and Claude Code's own state file whole with a copy kept (#3487); fails_when=VS Code's entry lacks the type and tools Copilot's file takes, Claude Code's lacks the type its CLI writes or is written with no copy, or a file is a synced or commented one
  it("writes each file agent's own documented file, in its shape", () => {
    const keepingCopy = AGENT_CLIENT_DEFINITIONS.filter((each) =>
      each.files?.some((file) => file.backup),
    );
    expect(keepingCopy.map((each) => each.id)).toEqual(["claude-code"]);
    const files = Object.fromEntries(
      AGENT_CLIENT_DEFINITIONS.filter((each) => each.setup === "file").map((each) => [
        each.id,
        each.files?.map((file) => [file.path.join("/"), (file.entry?.(LAUNCH) ?? entry) as object]),
      ]),
    );
    expect(files).toEqual({
      "claude-code": [[".claude.json", { type: "stdio", ...entry }]],
      codex: [[".codex/config.toml", entry]],
      vscode: [[".copilot/mcp-config.json", { type: "stdio", ...entry, tools: ["*"] }]],
      antigravity: [[".gemini/config/mcp_config.json", entry]],
      cline: [[".cline/data/settings/cline_mcp_settings.json", entry]],
      "kimi-code": [[".kimi-code/mcp.json", entry]],
      workbuddy: [[".workbuddy/mcp.json", entry]],
    });
  });

  // protects=the Skill goes where each agent reads Skills, the shared folder first where it reads it; fails_when=an agent's Skill lands in a folder it doesn't read, or Claude Code is given the shared folder
  it("puts the Skill in the folder each agent reads first", () => {
    const first = Object.fromEntries(
      AGENT_CLIENT_DEFINITIONS.map((each) => [each.id, each.skills?.[0]?.join("/") ?? null]),
    );
    expect(first).toMatchObject({
      "claude-code": ".claude/skills",
      codex: ".agents/skills",
      cursor: ".agents/skills",
      vscode: ".copilot/skills",
      opencode: ".agents/skills",
      openclaw: ".agents/skills",
      "gemini-cli": ".agents/skills",
      cline: ".cline/skills",
      antigravity: ".gemini/config/skills",
      workbuddy: null,
      other: null,
    });
  });

  // protects=only the agents whose own documentation gives a link that types a prompt and doesn't send it have one, in the form the page gives, within its limit (#3373); fails_when=an agent gets a link its page doesn't give, the form drifts, or a prompt past the limit is linked
  it("gives a prompt link only where the agent's documentation gives one, within its limit", () => {
    expect(AGENT_CLIENT_DEFINITIONS.filter((each) => each.prompt).map((each) => each.id)).toEqual([
      "claude-desktop",
      "claude-code",
      "codex",
      "cursor",
    ]);
    expect(promptLinkFor("claude-desktop", "Fix it?")).toBe("claude://claude.ai/new?q=Fix%20it%3F");
    expect(promptLinkFor("claude-code", "Fix it?")).toBe("claude-cli://open?q=Fix%20it%3F");
    expect(promptLinkFor("codex", "Fix it?")).toBe("codex://new?prompt=Fix%20it%3F");
    expect(promptLinkFor("cursor", "Fix it?")).toBe(
      "cursor://anysphere.cursor-deeplink/prompt?text=Fix%20it%3F",
    );
    expect(promptLinkFor("claude-code", "a".repeat(5_000))).not.toBeNull();
    expect(promptLinkFor("claude-code", "a".repeat(5_001))).toBeNull();
    // Cursor counts the whole link once encoded: a Chinese character takes nine.
    expect(promptLinkFor("cursor", "渡".repeat(1_200))).toBeNull();
    expect(promptLinkFor("cursor", "渡".repeat(1_000))).not.toBeNull();
    for (const id of ["vscode", "opencode", "gemini-cli", "other"]) {
      expect(promptLinkFor(id, "Fix it?"), id).toBeNull();
    }
    expect(promptLinkFor(null, "Fix it?")).toBeNull();
  });

  // protects=every command-line AI whose Note conversation needs no set-up is declared once in clients.ts, matches HOSTED_CLIENTS, carries an install URL, and distinguishes its CLI command from a desktop app; fails_when=a Note-conversation CLI is missing noteConversation or installUrl, HOSTED_CLIENTS drifts from clients.ts, or ChatGPT.app alone counts as the Codex CLI
  it("declares every Note-conversation CLI capability in clients.ts and distinguishes CLI commands from desktop apps", async () => {
    const noteCli = AGENT_CLIENT_DEFINITIONS.filter((each) => each.noteConversation === true);
    expect(noteCli.map((each) => each.id)).toEqual([
      "claude-code",
      "codex",
      "copilot-cli",
      "opencode",
      "antigravity",
      "gemini-cli",
      "qwen-code",
      "kimi-code",
      "goose",
      "custom-acp",
    ]);
    expect(NOTE_CONVERSATION_CLIENTS).toEqual(noteCli.map((each) => each.id));
    expect(HOSTED_CLIENTS).toEqual(noteCli.map((each) => each.id));
    for (const client of AGENT_CLIENT_DEFINITIONS) {
      expect(isNoteConversationClient(client.id), client.id).toBe(client.noteConversation === true);
    }
    expect(isNoteConversationClient(null)).toBe(false);
    expect(isNoteConversationClient(undefined)).toBe(false);
    for (const client of noteCli) {
      if (client.id === "custom-acp") continue;
      expect(client.commands?.length ?? 0, client.id).toBeGreaterThan(0);
      expect(client.installUrl, client.id).toMatch(/^https:\/\//);
    }

    const places = {
      home: "/home/ada",
      platform: "darwin" as const,
      applications: ["/Applications"],
      commandFolders: ["/usr/local/bin"],
    };
    const lookWith = (existing: readonly string[], runnable: readonly string[]) => ({
      exists: async (path: string) => existing.includes(path),
      runnable: async (path: string) => runnable.includes(path),
      read: async () => null,
      list: async () => [],
    });

    // OpenCode installed on PATH or in ~/.opencode/bin counts as command-installed; absent does not.
    const opencode = definition("opencode");
    expect(
      await isCommandInstalled(opencode, places, lookWith([], ["/usr/local/bin/opencode"])),
    ).toBe(true);
    expect(
      await isCommandInstalled(
        opencode,
        places,
        lookWith([], ["/home/ada/.opencode/bin/opencode"]),
      ),
    ).toBe(true);
    expect(await isCommandInstalled(opencode, places, lookWith([], []))).toBe(false);

    // Windows checks .exe/.cmd/.bat/.com on PATH and ~/.opencode/bin/opencode.exe.
    const winPlaces = {
      home: "C:\\Users\\ada",
      platform: "win32" as const,
      applications: ["C:\\Program Files"],
      commandFolders: ["C:\\Tools"],
    };
    const norm = (path: string) => path.replaceAll("\\", "/");
    const winLook = (runnable: readonly string[]) => ({
      exists: async () => false,
      runnable: async (path: string) => runnable.map(norm).includes(norm(path)),
      read: async () => null,
      list: async () => [],
    });
    expect(
      await isCommandInstalled(
        opencode,
        winPlaces,
        winLook(["C:/Users/ada/.opencode/bin/opencode.exe"]),
      ),
    ).toBe(true);
    expect(await isCommandInstalled(opencode, winPlaces, winLook(["C:/Tools/opencode.cmd"]))).toBe(
      true,
    );
    expect(await isCommandInstalled(opencode, winPlaces, winLook([]))).toBe(false);

    // Claude Code installed on PATH or in ~/.local/bin counts as command-installed.
    const claudeCode = definition("claude-code");
    expect(
      await isCommandInstalled(claudeCode, places, lookWith([], ["/home/ada/.local/bin/claude"])),
    ).toBe(true);
    expect(await isCommandInstalled(claudeCode, places, lookWith([], []))).toBe(false);

    // ChatGPT.app alone makes Codex "installed", but NOT command-installed for a Note's conversation.
    const codex = definition("codex");
    const chatGptAppOnly = lookWith(["/Applications/ChatGPT.app"], []);
    expect(await isInstalled(codex, places, chatGptAppOnly)).toBe(true);
    expect(await isCommandInstalled(codex, places, chatGptAppOnly)).toBe(false);
    expect(await isCommandInstalled(codex, places, lookWith([], ["/usr/local/bin/codex"]))).toBe(
      true,
    );
  });
});

describe("a state file's numbers are kept exactly or the file is left alone (#3487)", () => {
  const ENTRY = { type: "stdio", command: "c", args: [], env: {} };
  const kept = (text: string) => withMcpServersEntry(text, ENTRY);
  afterEach(() => vi.restoreAllMocks());

  it("judges a whole number past the safe range inexact, however it is written", () => {
    for (const value of [JSON.parse("12345678901234567890"), 2 ** 53, -(2 ** 53) - 2, 1e300]) {
      expect(isInexactNumber(value), String(value)).toBe(true);
    }
    for (const value of [
      0,
      -0,
      41,
      Number.MAX_SAFE_INTEGER,
      0.1,
      1.5e-7,
      "12345678901234567890",
      null,
    ]) {
      expect(isInexactNumber(value), String(value)).toBe(false);
    }
  });

  it.each([
    "12345678901234567890",
    "-12345678901234567890",
    "12345678901234567890.0",
    "1.2345678901234567e19",
    "9007199254740993",
  ])("refuses a file holding %s, which JSON can't write back as it was", (number) => {
    expect(() => kept(`{"count": ${number}}`)).toThrow(/can't be kept exactly/);
    expect(() => kept(`{"nested": {"list": [${number}]}}`)).toThrow(/can't be kept exactly/);
  });

  it("keeps the numbers JSON writes back as they were", () => {
    const written = kept('{"a": 9007199254740991, "b": 0.1, "c": -3, "d": 1.5e-7, "e": 0}');
    expect(JSON.parse(written)).toMatchObject({
      a: 9007199254740991,
      b: 0.1,
      c: -3,
      d: 1.5e-7,
      e: 0,
    });
  });

  it("refuses the same where the runtime gives a reviver no source text", () => {
    const parse = JSON.parse.bind(JSON);
    vi.spyOn(JSON, "parse").mockImplementation((text, reviver) =>
      parse(text, reviver ? (key, value) => reviver(key, value) : undefined),
    );
    expect(() => kept('{"count": 12345678901234567890}')).toThrow(/can't be kept exactly/);
    expect(() => kept('{"count": 12345678901234567890.0}')).toThrow(/can't be kept exactly/);
    expect(JSON.parse(kept('{"count": 12}')).count).toBe(12);
  });
});

describe("IncarnaMind's entry read back from a settings file, in each format", () => {
  const SOCKET = LAUNCH.env.INCARNAMIND_AGENT_SOCKET ?? "";
  const elsewhere = {
    ...LAUNCH,
    env: { ...LAUNCH.env, INCARNAMIND_AGENT_SOCKET: "/other/agents.sock" },
  };
  // The User's own server names this profile's socket too, outside IncarnaMind's entry.
  const FORMATS = [
    {
      format: "mcp-servers-json",
      written: (launch: AgentLaunch) =>
        withMcpServersEntry(
          JSON.stringify({ mcpServers: { notes: { command: "n", args: [SOCKET] } } }),
          { type: "stdio", ...serverEntry(launch) },
        ),
    },
    {
      format: "codex-toml",
      written: (launch: AgentLaunch) =>
        withCodexTable(
          `[mcp_servers.notes]\ncommand = "n"\nenv = { WATCH = ${JSON.stringify(SOCKET)} }\n`,
          codexTable(launch),
        ),
    },
  ] as const;

  it.each(FORMATS)(
    "$format: an empty key matches the entry whatever key it holds, and only a wrong key misses it",
    ({ format, written }) => {
      const text = written(LAUNCH);
      expect(writtenCommand(format, text, "")).toBe(LAUNCH.command);
      expect(writtenCommand(format, text, "k3y")).toBe(LAUNCH.command);
      expect(writtenCommand(format, text, "another-key")).toBeNull();
      expect(writtenCommand(format, "", "")).toBeNull();
    },
  );

  it.each(FORMATS)(
    "$format: the socket is the one in IncarnaMind's own entry, not one named elsewhere in the file",
    ({ format, written }) => {
      expect(writtenEntry(format, written(LAUNCH), "")).toEqual({
        command: LAUNCH.command,
        socket: SOCKET,
      });
      expect(writtenEntry(format, written(elsewhere), "")?.socket).toBe("/other/agents.sock");
    },
  );

  /** IncarnaMind's Codex table with its command and env lines as given. */
  const codexWith = (command: string, env: string) =>
    `model = "gpt-6-luna"\n\n[mcp_servers.incarnamind]\n${command}\nargs = []\n${env}\n`;

  it("codex-toml: the socket is read from the env table itself, never from a comment after it", () => {
    const text = codexWith(
      `command = ${JSON.stringify(LAUNCH.command)}`,
      `env = { INCARNAMIND_AGENT_SOCKET = "/other/agents.sock" } # INCARNAMIND_AGENT_SOCKET = "/ours/agents.sock"`,
    );
    expect(writtenEntry("codex-toml", text, "")).toEqual({
      command: LAUNCH.command,
      socket: "/other/agents.sock",
    });
  });

  it("codex-toml: a command line with a comment after it is still read", () => {
    const text = codexWith(
      `command = ${JSON.stringify(LAUNCH.command)} # where IncarnaMind is`,
      `env = { INCARNAMIND_AGENT_SOCKET = ${JSON.stringify(SOCKET)} }`,
    );
    expect(writtenEntry("codex-toml", text, "")).toEqual({
      command: LAUNCH.command,
      socket: SOCKET,
    });
  });

  it("an entry whose program or socket isn't in a form this reads is still an entry, with that part unknown", () => {
    expect(
      writtenEntry(
        "codex-toml",
        codexWith(
          `command = ${JSON.stringify(LAUNCH.command)}`,
          `env = { INCARNAMIND_AGENT_SOCKET = /ours/agents.sock }`,
        ),
        "",
      ),
    ).toEqual({ command: LAUNCH.command, socket: null });
    expect(
      writtenEntry(
        "codex-toml",
        codexWith(
          "command = [1]",
          `env = { INCARNAMIND_AGENT_SOCKET = ${JSON.stringify(SOCKET)} }`,
        ),
        "",
      ),
    ).toEqual({ command: null, socket: SOCKET });
    expect(
      writtenEntry(
        "mcp-servers-json",
        JSON.stringify({
          mcpServers: { incarnamind: { command: 7, env: { INCARNAMIND_AGENT_SOCKET: 8 } } },
        }),
        "",
      ),
    ).toEqual({ command: null, socket: null });
    expect(writtenEntry("codex-toml", 'model = "gpt-6-luna"\n', "")).toBeNull();
    expect(writtenEntry("mcp-servers-json", JSON.stringify({ mcpServers: {} }), "")).toBeNull();
  });

  it("declares waitsForToolsListed and command-line program flags from client definitions (#4049)", () => {
    expect(clientWaitsForToolsListed("qwen-code")).toBe(true);
    expect(clientWaitsForToolsListed("gemini-cli")).toBe(false);
    expect(clientWaitsForToolsListed("claude-code")).toBe(false);
    expect(clientWaitsForToolsListed("codex")).toBe(false);
    expect(clientWaitsForToolsListed("opencode")).toBe(true);
    expect(clientWaitsForToolsListed(null)).toBe(false);

    expect(isCommandLineProgram("kimi-code")).toBe(true);
    expect(isCommandLineProgram("cursor")).toBe(true);
    expect(isCommandLineProgram("copilot-cli")).toBe(true);
    expect(isCommandLineProgram("cline")).toBe(true);
    expect(isCommandLineProgram("gemini-cli")).toBe(true);
    expect(isCommandLineProgram("qwen-code")).toBe(true);
    expect(isCommandLineProgram("antigravity")).toBe(true);
    const agyDef = AGENT_CLIENT_DEFINITIONS.find((each) => each.id === "antigravity");
    expect(agyDef?.commands).toContain("agy");
    expect(isCommandLineProgram("goose")).toBe(true);
    expect(isCommandLineProgram("claude-desktop")).toBe(false);
    expect(isCommandLineProgram("workbuddy")).toBe(false);
    expect(isCommandLineProgram("codex")).toBe(false);
    expect(isCommandLineProgram("other")).toBe(false);

    expect(asksOutsideNote("claude-code")).toBe(false);
    expect(asksOutsideNote("codex")).toBe(false);
    expect(asksOutsideNote("copilot-cli")).toBe(false);
    expect(asksOutsideNote("opencode")).toBe(false);
    expect(asksOutsideNote("qwen-code")).toBe(false);
    expect(asksOutsideNote("kimi-code")).toBe(false);
    expect(asksOutsideNote("antigravity")).toBe(false);
    expect(asksOutsideNote("gemini-cli")).toBe(false);
    expect(asksOutsideNote("goose")).toBe(false);
    expect(asksOutsideNote("custom-acp")).toBe(false);
    expect(asksOutsideNote("claude-desktop")).toBe(false);
    expect(asksOutsideNote("workbuddy")).toBe(false);
    expect(asksOutsideNote("other")).toBe(true);
    expect(asksOutsideNote("aider")).toBe(true);
    expect(asksOutsideNote(null)).toBe(true);
    expect(asksOutsideNote(undefined)).toBe(false);
    expect(asksOutsideNote("cursor")).toBe(true);
    expect(asksOutsideNote("cline")).toBe(true);
  });

  it("keeps docs/privacy.md ai_connected program list in exact sync with AI_PROGRAMS", async () => {
    const { readFile } = await import("node:fs/promises");
    const { resolve } = await import("node:path");
    const { AI_PROGRAMS } = await import("../../src/core/usagePrograms");
    const privacy = await readFile(resolve(process.cwd(), "docs/privacy.md"), "utf8");
    const row = privacy.split("\n").find((line) => line.startsWith("| `ai_connected` |"));
    expect(row).toBeDefined();
    const match = row?.match(/\(([^)]+)\)/);
    expect(match?.[1]).toBeDefined();
    const listed = [...(match?.[1] ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    expect(listed).toEqual([...AI_PROGRAMS]);
  });
});
