/**
 * Setting IncarnaMind up in the User's agent from Settings → AI (#351):
 * one click where the agent allows it, the key handed over behind the scenes,
 * the agent's settings file written only as shown, with Undo, and tidied when
 * the agent is disconnected. Every path is in a temporary home folder.
 */
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type AgentLaunch, type Core, DATABASE_FILE } from "../../src/core";
import { SERVER_INSTRUCTIONS } from "../../src/core/agents/mcp";
import { SKILL_MARKDOWN } from "../../src/core/agents/skill";
import {
  AGENT_CLIENT_IDS,
  ALL_SHARED_ID,
  type DataFlowStatus,
  type DataKind,
} from "../../src/core/api";
import { openPackage } from "../../src/core/documents/formats/zip";
import { openDatabase } from "../../src/core/storage";
import { installAgent, installSigns } from "../helpers/agentInstalls";
import {
  agentsAdapter,
  buildAgentShim,
  connectedTwice,
  connectLegacyAgent,
} from "../helpers/agents";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const TOKEN_ENV = "INCARNAMIND_AGENT_TOKEN";

async function started() {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const links: string[] = [];
  const opened: string[] = [];
  const shim = await buildAgentShim();
  const core = startCore(dataDir, {
    paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
    agents: {
      ...(await agentsAdapter(dataDir)),
      shimScript: shim,
      applications: [applications],
      commandFolders: async () => [commands],
      openLink: async (url) => {
        links.push(url);
      },
    },
    shell: {
      openPath: async (path) => {
        opened.push(path);
      },
      showItemInFolder: () => undefined,
    },
  });
  const sources = await createSourceFolder();
  const [tides] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Tides.md",
      "# Tides\n\nSpring tides come at new and full moon, when the sun and the moon pull in line.\n",
    ),
  ]);
  if (!tides) throw new Error("Nothing was added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(tides.id, coast.id);
  await core.setAgentsEnabled(true);
  return { core, home, applications, commands, links, opened, shim, coast, dataDir };
}

/** The settings an agent was given, as it would start the server. */
const launchIn = (entry: { command: string; args: string[]; env: Record<string, string> }) =>
  entry satisfies AgentLaunch;

async function searchesThrough(core: Core, launch: AgentLaunch) {
  const agent = await connectLegacyAgent(launch);
  const found = await agent.callTool({ name: "search", arguments: { query: "spring tides" } });
  expect(found.isError ?? false).toBe(false);
  void core;
}

describe("setting an agent up", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("lists the agents on this computer first", async () => {
    const { core, home, applications, commands } = await started();
    await installAgent("codex", { applications, commands, home }, "command");
    await installAgent("cursor", { applications, commands, home });
    const clients = await core.listAgentClients();
    expect(clients.slice(0, 2).map((each) => [each.id, each.installed])).toEqual([
      ["codex", true],
      ["cursor", true],
    ]);
    expect(clients.at(-1)).toMatchObject({ id: "other", installed: false, setup: "manual" });
    // The agents in wide use, and "Other agent" for the rest (ADR-0019, #3374); custom-acp is configured via its own row.
    expect(clients.map((each) => each.id).sort()).toEqual(
      AGENT_CLIENT_IDS.filter((id) => id !== "custom-acp").sort(),
    );
    expect(clients.find((each) => each.id === "devin")?.otherNames).toContain("Windsurf");
    expect(clients.find((each) => each.id === "codex")?.name).toBe("ChatGPT");
  });

  it("names a new Codex pairing as the list does, in either language, and keeps the name it had", async () => {
    const { core, coast } = await started();
    const english = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(english.pairing.name).toBe("ChatGPT");
    await core.updateSettings({ user: { language: "zh-CN" } });
    const again = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(again.pairing).toMatchObject({ id: english.pairing.id, name: "ChatGPT" });
    await core.disconnectAgent(english.pairing.id);
    const chinese = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(chinese.pairing.name).toBe("ChatGPT");
  });

  it("writes Codex's settings as shown, works from them, and takes them back with Undo", async () => {
    const { core, home, coast } = await started();
    const path = join(home, ".codex", "config.toml");
    await mkdir(join(home, ".codex"));
    const theirs = 'model = "gpt-6-luna"\n\n[mcp_servers.github]\ncommand = "gh-mcp"\n';
    await writeFile(path, theirs);

    const preview = await core.previewAgentSetup("codex");
    expect(preview?.path).toBe(path);
    expect(preview?.change).toContain("[mcp_servers.incarnamind]");
    expect(preview?.change).toContain("•••••••");

    const { pairing, result } = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(result).toEqual({ kind: "wrote", path });
    expect(pairing).toMatchObject({
      name: "ChatGPT",
      client: "codex",
      folderIds: [coast.id],
    });
    const written = await readFile(path, "utf8");
    expect(written.startsWith(theirs.trimEnd())).toBe(true);
    const token = (await core.getAgentLaunch(pairing.id)).env[TOKEN_ENV] ?? "";
    expect(written).toContain(`INCARNAMIND_AGENT_TOKEN = "${token}"`);
    expect(written).toContain("tool_timeout_sec = 120");
    await searchesThrough(core, await core.getAgentLaunch(pairing.id));

    await core.undoAgentSetup(pairing.id);
    expect(await readFile(path, "utf8")).toBe(theirs);
    expect((await core.getAgents()).pairings).toEqual([]);
  });

  it.each([
    ["antigravity", [".gemini", "config", "mcp_config.json"], "Antigravity"],
    ["workbuddy", [".workbuddy", "mcp.json"], "WorkBuddy"],
    ["vscode", [".copilot", "mcp-config.json"], "VS Code"],
    ["cline", [".cline", "data", "settings", "cline_mcp_settings.json"], "Cline"],
    ["kimi-code", [".kimi-code", "mcp.json"], "Kimi Code"],
  ] as const)(
    "adds itself to %s's own mcpServers file, keeps the User's servers, and leaves when disconnected",
    async (client, segments, name) => {
      const { core, home, coast } = await started();
      const path = join(home, ...segments);
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(
        path,
        JSON.stringify({ theme: "dark", mcpServers: { notes: { command: "n" } } }),
      );

      const preview = await core.previewAgentSetup(client);
      expect(preview?.path).toBe(path);
      const { pairing, result } = await core.setUpAgent({ client, folderIds: [coast.id] });
      expect(result).toEqual({ kind: "wrote", path });
      expect(pairing.name).toBe(name);
      const settings = JSON.parse(await readFile(path, "utf8"));
      expect(settings.theme).toBe("dark");
      expect(Object.keys(settings.mcpServers)).toEqual(["notes", "incarnamind"]);
      await searchesThrough(core, launchIn(settings.mcpServers.incarnamind));
      // Copied again from its Details, it comes in the same shape.
      const again = JSON.parse((await core.copyAgentSetup(pairing.id)).text);
      expect(again.mcpServers.incarnamind).toEqual(settings.mcpServers.incarnamind);

      await core.disconnectAgent(pairing.id);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
        theme: "dark",
        mcpServers: { notes: { command: "n" } },
      });
    },
  );

  describe("Disconnect and the settings file IncarnaMind made", () => {
    /** Connects, quits and starts again on the same folders, as a restart does. */
    async function restarted(
      client: "workbuddy" | "antigravity" | "codex" | "vscode" | "cline" | "kimi-code",
      existing?: { file: readonly string[]; text: string },
    ) {
      const dataDir = await createTempDataFolder();
      const home = await createTempDataFolder();
      const tempDir = await createTempDataFolder();
      const keychain = createMemoryKeychain();
      const start = async () =>
        startCore(dataDir, {
          keychain,
          paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
          agents: {
            ...(await agentsAdapter(dataDir)),
            shimScript: await buildAgentShim(),
            applications: [await createTempDataFolder()],
          },
        });
      const first = await start();
      await first.setAgentsEnabled(true);
      const coast = await first.createLibraryGroup({ name: "Coast", description: "The sea." });
      if (existing) {
        await mkdir(join(home, ...existing.file.slice(0, -1)), { recursive: true });
        await writeFile(join(home, ...existing.file), existing.text);
      }
      const { pairing } = await first.setUpAgent({ client, folderIds: [coast.id] });
      first.close();
      return { core: await start(), home, pairing, coast };
    }

    it.each([
      ["workbuddy", ".workbuddy", [".workbuddy", "mcp.json"]],
      ["antigravity", ".gemini", [".gemini", "config", "mcp_config.json"]],
      ["codex", ".codex", [".codex", "config.toml"]],
      ["vscode", ".copilot", [".copilot", "mcp-config.json"]],
      ["cline", ".cline", [".cline", "data", "settings", "cline_mcp_settings.json"]],
      ["kimi-code", ".kimi-code", [".kimi-code", "mcp.json"]],
    ] as const)(
      "takes away the file and the folder it made for %s, which never made the agent found here",
      async (client, folder, file) => {
        const { core, home, pairing } = await restarted(client);
        expect(await readFile(join(home, ...file), "utf8")).toContain("incarnamind");
        expect((await core.listAgentClients()).find((each) => each.id === client)?.installed).toBe(
          false,
        );
        await core.disconnectAgent(pairing.id);
        await expect(stat(join(home, folder))).rejects.toThrow(/ENOENT/);
        expect((await core.listAgentClients()).find((each) => each.id === client)?.installed).toBe(
          false,
        );
      },
    );

    it("Undo takes the folder it made away too", async () => {
      const { core, home, coast } = await started();
      const { pairing } = await core.setUpAgent({ client: "workbuddy", folderIds: [coast.id] });
      await core.undoAgentSetup(pairing.id);
      await expect(stat(join(home, ".workbuddy"))).rejects.toThrow(/ENOENT/);
    });

    it.each([
      [
        "codex",
        [".codex", "config.toml"],
        'model = "gpt-6-luna"\n\n[mcp_servers.github]\ncommand = "gh-mcp"\n',
      ],
      [
        "antigravity",
        [".gemini", "config", "mcp_config.json"],
        `${JSON.stringify({ theme: "dark", mcpServers: { notes: { command: "n" } } }, null, 2)}\n`,
      ],
    ] as const)(
      "keeps the %s file that was there before, byte for byte",
      async (client, file, text) => {
        const { core, home, pairing } = await restarted(client, { file, text });
        await core.disconnectAgent(pairing.id);
        expect(await readFile(join(home, ...file), "utf8")).toBe(text);
      },
    );

    it("keeps a file it made once the User added a server of their own, with only that server left", async () => {
      const { core, home, pairing } = await restarted("workbuddy");
      const path = join(home, ".workbuddy", "mcp.json");
      const settings = JSON.parse(await readFile(path, "utf8"));
      settings.mcpServers.notes = { command: "n" };
      await writeFile(path, JSON.stringify(settings));
      await core.disconnectAgent(pairing.id);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
        mcpServers: { notes: { command: "n" } },
      });
    });
  });

  it("leaves a settings file it can't read alone, and gives the settings to paste instead", async () => {
    const { core, home, coast } = await started();
    const path = join(home, ".workbuddy", "mcp.json");
    await mkdir(join(home, ".workbuddy"));
    await writeFile(path, "{ // comments aren't JSON\n}");
    const { pairing, result } = await core.setUpAgent({
      client: "workbuddy",
      folderIds: [coast.id],
    });
    expect(result).toMatchObject({ kind: "copy", how: "settings", path });
    expect(await readFile(path, "utf8")).toBe("{ // comments aren't JSON\n}");
    if (result.kind !== "copy") throw new Error("Expected settings to copy.");
    const token = (await core.getAgentLaunch(pairing.id)).env[TOKEN_ENV] ?? "";
    expect(result.text).toContain(token);
    expect(result.shown).not.toContain(token);
  });

  it.each(["opencode", "openclaw", "gemini-cli", "qwen-code"] as const)(
    "gives %s a line to run that starts the server, and writes none of its settings",
    async (client) => {
      const { core, home, coast } = await started();
      const { pairing, result } = await core.setUpAgent({ client, folderIds: [coast.id] });
      if (result.kind !== "copy") throw new Error("Expected a line to copy.");
      const token = (await core.getAgentLaunch(pairing.id)).env[TOKEN_ENV] ?? "";
      expect(result.how).toBe("command");
      expect(result.text).toContain(token);
      expect(result.shown).not.toContain(token);
      expect((await core.copyAgentSetup(pairing.id)).text).toBe(result.text);
      // Only the Skill, in the shared folder these agents read.
      expect(await readdir(home)).toEqual([".agents"]);
      await core.disconnectAgent(pairing.id);
      expect(await readdir(home)).toEqual([]);
    },
  );

  it("leaves the settings an agent's own line wrote to that agent when it is disconnected", async () => {
    const { core, home, coast } = await started();
    const { pairing } = await core.setUpAgent({ client: "gemini-cli", folderIds: [coast.id] });
    // What `gemini mcp add -s user` wrote when the User ran the line: Gemini CLI's, not ours.
    const path = join(home, ".gemini", "settings.json");
    await mkdir(join(home, ".gemini"));
    const theirs = JSON.stringify({
      mcpServers: { incarnamind: launchIn(await core.getAgentLaunch(pairing.id)) },
    });
    await writeFile(path, theirs);
    await core.disconnectAgent(pairing.id);
    expect(await readFile(path, "utf8")).toBe(theirs);
    expect((await core.getAgents()).pairings).toEqual([]);
  });

  it.each(["devin", "zed", "trae", "qoder", "codebuddy", "minimax-code", "kilo-code"] as const)(
    "gives %s the settings to paste into its own screen, and writes nothing but a Skill",
    async (client) => {
      const { core, home, coast } = await started();
      const { pairing, result } = await core.setUpAgent({ client, folderIds: [coast.id] });
      if (result.kind !== "copy") throw new Error("Expected settings to copy.");
      expect(result.how).toBe("settings");
      const pasted = JSON.parse(result.text);
      await searchesThrough(core, launchIn(pasted.mcpServers?.incarnamind ?? pasted.incarnamind));
      for (const name of await readdir(home)) {
        expect([".agents", ".qoder", ".codebuddy", ".kilo", ".config"].includes(name), name).toBe(
          true,
        );
      }
      await core.disconnectAgent(pairing.id);
      expect(await readdir(home)).toEqual([]);
    },
  );

  it('gives "Other agent" settings an MCP client can start, under the name the User types', async () => {
    const { core, coast } = await started();
    const { pairing, result } = await core.setUpAgent({
      client: "other",
      folderIds: [coast.id],
      name: "Research bot",
    });
    expect(pairing.name).toBe("Research bot");
    if (result.kind !== "copy") throw new Error("Expected settings to copy.");
    expect(result).toMatchObject({ how: "settings" });
    const settings = JSON.parse(result.text);
    await searchesThrough(core, launchIn(settings.mcpServers.incarnamind));
  });

  it("opens Cursor on its own install link", async () => {
    const { core, links, coast } = await started();
    const cursor = await core.setUpAgent({ client: "cursor", folderIds: [coast.id] });
    expect(cursor.result).toEqual({ kind: "opened", how: "link" });

    const cursorUrl = new URL(links[0] ?? "");
    expect(cursorUrl.protocol).toBe("cursor:");
    const config = JSON.parse(
      Buffer.from(cursorUrl.searchParams.get("config") ?? "", "base64").toString(),
    );
    await searchesThrough(core, launchIn(config));
  });

  it("opens Claude on an install bundle carrying the shim, in English and Chinese", async () => {
    const { core, opened, shim, coast } = await started();
    const { pairing, result } = await core.setUpAgent({
      client: "claude-desktop",
      folderIds: [coast.id],
    });
    expect(result).toEqual({ kind: "opened", how: "bundle" });
    expect(opened[0]).toMatch(/IncarnaMind\.mcpb$/);
    const bundle = openPackage(await readFile(opened[0] ?? ""));
    const manifest = JSON.parse(new TextDecoder().decode(await bundle.read("manifest.json")));
    expect(manifest).toMatchObject({
      manifest_version: "0.3",
      name: "incarnamind",
      server: { type: "node", entry_point: "server/index.js" },
    });
    const token = (await core.getAgentLaunch(pairing.id)).env[TOKEN_ENV];
    expect(manifest.server.mcp_config.env[TOKEN_ENV]).toBe(token);
    expect(manifest.server.mcp_config.env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(Buffer.from((await bundle.read("server/index.js")) ?? [])).toEqual(await readFile(shim));
    const zh = JSON.parse(
      new TextDecoder().decode(await bundle.read("mcpb-resources/zh-Hans.json")),
    );
    expect(zh.description).toMatch(/引文/);
  });

  describe("Claude Code's settings file (#3487)", () => {
    const FILE = [".claude.json"] as const;
    /** What Claude Code keeps in its own file, beside the servers. */
    const theirs = {
      firstStartTime: "2026-11-20T15:59:24.401Z",
      userID: "b0ed6c26",
      numStartups: 41,
      projects: { "/Users/ada/work": { allowedTools: [], history: ["one", "two"] } },
      mcpServers: { notes: { type: "stdio", command: "n", args: [], env: {} } },
    };
    const text = `${JSON.stringify(theirs, null, 2)}\n`;

    it("adds itself to the file, shown first, keeps all the rest and a copy of it, and works", async () => {
      const { core, home, coast } = await started();
      const path = join(home, ...FILE);
      await writeFile(path, text, { mode: 0o640 });

      const preview = await core.previewAgentSetup("claude-code");
      expect(preview).toMatchObject({ path, backup: `${path}.incarnamind-backup` });
      expect(JSON.parse(preview?.change ?? "").mcpServers.incarnamind.type).toBe("stdio");
      expect(preview?.change).toContain("•••••••");

      const { pairing, result } = await core.setUpAgent({
        client: "claude-code",
        folderIds: [coast.id],
      });
      expect(result).toEqual({ kind: "wrote", path });
      const settings = JSON.parse(await readFile(path, "utf8"));
      expect({ ...settings, mcpServers: { notes: settings.mcpServers.notes } }).toEqual(theirs);
      expect(Object.keys(settings.mcpServers)).toEqual(["notes", "incarnamind"]);
      expect(settings.mcpServers.incarnamind.type).toBe("stdio");
      // The file keeps its mode; the copy, which holds the User's account, is for them alone.
      expect((await stat(path)).mode & 0o777).toBe(0o640);
      expect(await readFile(`${path}.incarnamind-backup`, "utf8")).toBe(text);
      expect((await stat(`${path}.incarnamind-backup`)).mode & 0o777).toBe(0o600);
      expect((await readdir(home)).filter((name) => name.includes("incarnamind-new"))).toEqual([]);
      await searchesThrough(core, launchIn(settings.mcpServers.incarnamind));
      // Its Details still give the line Claude Code documents.
      expect((await core.copyAgentSetup(pairing.id)).text).toMatch(/^claude mcp add --scope user /);

      await core.disconnectAgent(pairing.id);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(theirs);
      await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
    });

    it("makes the file when Claude Code has made none, and takes it away again", async () => {
      const { core, home, coast } = await started();
      const path = join(home, ...FILE);
      expect((await core.previewAgentSetup("claude-code"))?.backup).toBeNull();
      const { pairing } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
      expect(Object.keys(JSON.parse(await readFile(path, "utf8")))).toEqual(["mcpServers"]);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
      await core.disconnectAgent(pairing.id);
      expect(await readdir(home)).toEqual([]);
    });

    it.each([
      ["comments", "{ // Claude Code doesn't write these\n}"],
      ["a list", "[1, 2]"],
      ["a number it can't keep", '{"messageCount": 12345678901234567890, "mcpServers": {}}'],
      ["servers that aren't an object", '{"mcpServers": []}'],
    ])(
      "leaves a file with %s alone, with no copy, and gives the line to run instead",
      async (_name, given) => {
        const { core, home, coast } = await started();
        const path = join(home, ...FILE);
        await writeFile(path, given);
        const { pairing, result } = await core.setUpAgent({
          client: "claude-code",
          folderIds: [coast.id],
        });
        expect(result).toMatchObject({ kind: "copy", how: "command", path });
        if (result.kind !== "copy") throw new Error("Expected a line to copy.");
        expect(result.text).toMatch(/^claude mcp add --scope user incarnamind --env /);
        const token = (await core.getAgentLaunch(pairing.id)).env[TOKEN_ENV] ?? "";
        expect(result.text).toContain(token);
        expect(result.shown).not.toContain(token);
        expect(await readFile(path, "utf8")).toBe(given);
        expect((await readdir(home)).filter((name) => name.includes("backup"))).toEqual([]);
      },
    );

    it("takes only its own entry out once Claude Code has rewritten the file, on Undo and on Disconnect", async () => {
      for (const leave of ["undo", "disconnect"] as const) {
        const { core, home, coast } = await started();
        const path = join(home, ...FILE);
        await writeFile(path, text);
        const { pairing } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
        // Claude Code adds its own state at its next start, and the User a server.
        const now = JSON.parse(await readFile(path, "utf8"));
        now.numStartups = 42;
        now.mcpServers.mine = { type: "stdio", command: "m", args: [], env: {} };
        await writeFile(path, JSON.stringify(now));
        if (leave === "undo") await core.undoAgentSetup(pairing.id);
        else await core.disconnectAgent(pairing.id);
        delete now.mcpServers.incarnamind;
        expect(JSON.parse(await readFile(path, "utf8"))).toEqual(now);
        await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
      }
    });

    it("leaves no empty server list behind in a file that had none", async () => {
      const { core, home, coast } = await started();
      const path = join(home, ...FILE);
      const given = `${JSON.stringify({ userID: "b0ed6c26", numStartups: 3 }, null, 2)}\n`;
      await writeFile(path, given);
      const { pairing } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
      await core.disconnectAgent(pairing.id);
      expect(await readFile(path, "utf8")).toBe(given);
    });

    it("keeps its copy on Undo until the last Claude Code pairing goes, as Disconnect does", async () => {
      for (const undone of ["before", "after"] as const) {
        const { core, home, coast } = await started();
        const path = join(home, ...FILE);
        await writeFile(path, text);
        const one = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
        const two = await connectedTwice(core, "claude-code", "Claude Code 2", [coast.id]);
        if (undone === "before") {
          await core.undoAgentSetup(one.pairing.id);
          expect(await readFile(`${path}.incarnamind-backup`, "utf8")).toBe(text);
          await core.disconnectAgent(two.id);
        } else {
          await core.disconnectAgent(two.id);
          expect(await readFile(`${path}.incarnamind-backup`, "utf8")).toBe(text);
          await core.undoAgentSetup(one.pairing.id);
        }
        expect((await core.getAgents()).pairings).toEqual([]);
        expect(JSON.parse(await readFile(path, "utf8"))).toEqual(theirs);
        await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
      }
    });

    it("keeps its copy until the last Claude Code pairing goes", async () => {
      const { core, home, coast } = await started();
      const path = join(home, ...FILE);
      await writeFile(path, text);
      const first = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
      const second = await connectedTwice(core, "claude-code", "Claude Code 2", [coast.id]);
      // The second one's entry took the place of the first's: leaving the first changes nothing.
      const both = await readFile(path, "utf8");
      await core.disconnectAgent(first.pairing.id);
      expect((await readFile(path, "utf8")) === both).toBe(true);
      expect(await readFile(`${path}.incarnamind-backup`, "utf8")).toBe(text);
      await core.disconnectAgent(second.id);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(theirs);
      await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
    });
  });

  describe("a settings file the User keeps as a link, as a dotfiles manager does (#3487)", () => {
    const AGENTS = [
      { client: "claude-code", folder: [], name: ".claude.json", keeps: '"userID": "b0ed6c26"' },
      { client: "codex", folder: [".codex"], name: "config.toml", keeps: 'model = "gpt-6-luna"' },
    ] as const;
    const ours = (name: string) =>
      name.endsWith(".json") ? '{\n  "userID": "b0ed6c26"\n}\n' : 'model = "gpt-6-luna"\n';

    it.each(
      AGENTS.flatMap((agent) => [
        [agent.client, "absolute", agent] as const,
        [agent.client, "relative", agent] as const,
      ]),
    )(
      "%s: a %s link stays a link, its target holds the entry, and Disconnect puts the target back",
      async (_client, kind, agent) => {
        const { core, home, coast } = await started();
        const managed = await createTempDataFolder();
        const target = join(managed, agent.name);
        await writeFile(target, ours(agent.name), { mode: 0o640 });
        await mkdir(join(home, ...agent.folder), { recursive: true });
        const path = join(home, ...agent.folder, agent.name);
        await symlink(kind === "relative" ? relative(join(path, ".."), target) : target, path);

        const { pairing, result } = await core.setUpAgent({
          client: agent.client,
          folderIds: [coast.id],
        });
        expect(result).toEqual({ kind: "wrote", path });
        expect((await lstat(path)).isSymbolicLink()).toBe(true);
        expect(await readlink(path)).toBe(
          kind === "relative" ? relative(join(path, ".."), target) : target,
        );
        expect(await readFile(target, "utf8")).toContain("incarnamind");
        expect(await readFile(target, "utf8")).toContain(agent.keeps);
        expect((await stat(target)).mode & 0o777).toBe(0o640);
        expect(await readdir(managed)).toEqual([agent.name]);
        expect(
          (await readdir(join(home, ...agent.folder))).filter((name) => name.includes("-new")),
        ).toEqual([]);

        await core.disconnectAgent(pairing.id);
        expect((await lstat(path)).isSymbolicLink()).toBe(true);
        expect(await readFile(target, "utf8")).not.toContain("incarnamind");
        expect(await readdir(managed)).toEqual([agent.name]);
      },
    );

    it("keeps the copy of Claude Code's file beside the link the User knows, not its target", async () => {
      const { core, home, coast } = await started();
      const managed = await createTempDataFolder();
      const target = join(managed, "claude.json");
      await writeFile(target, ours(".claude.json"));
      const path = join(home, ".claude.json");
      await symlink(target, path);
      const { pairing } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
      expect(await readFile(`${path}.incarnamind-backup`, "utf8")).toBe(ours(".claude.json"));
      expect(await readdir(managed)).toEqual(["claude.json"]);
      await core.disconnectAgent(pairing.id);
      await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
    });

    it.each(AGENTS)(
      "%s: a link to nothing is left alone, and the User is given the line or the settings",
      async (agent) => {
        const { core, home, coast } = await started();
        const managed = await createTempDataFolder();
        const target = join(managed, agent.name);
        await mkdir(join(home, ...agent.folder), { recursive: true });
        const path = join(home, ...agent.folder, agent.name);
        await symlink(target, path);

        const { result } = await core.setUpAgent({ client: agent.client, folderIds: [coast.id] });
        expect(result.kind).toBe("copy");
        expect((await lstat(path)).isSymbolicLink()).toBe(true);
        expect(await readlink(path)).toBe(target);
        await expect(stat(target)).rejects.toThrow(/ENOENT/);
        expect(await readdir(managed)).toEqual([]);
        expect(
          (await readdir(join(home, ...agent.folder))).filter(
            (name) => name.includes("backup") || name.includes("-new"),
          ),
        ).toEqual([]);
      },
    );
  });

  describe("set-ups and a Disconnect at once on one settings file (#3487)", () => {
    const FILES = [
      {
        client: "claude-code",
        path: [".claude.json"],
        text: `${JSON.stringify({ userID: "b0ed6c26", mcpServers: { notes: { type: "stdio", command: "n", args: [], env: {} } } }, null, 2)}\n`,
        entries: (text: string) => Object.keys(JSON.parse(text).mcpServers ?? {}),
        mine: (text: string) => (text.match(/"INCARNAMIND_AGENT_TOKEN": "([^"]+)"/g) ?? []).length,
      },
      {
        client: "codex",
        path: [".codex", "config.toml"],
        text: 'model = "gpt-6-luna"\n\n[mcp_servers.github]\ncommand = "gh-mcp"\n',
        entries: (text: string) =>
          [...text.matchAll(/^\[mcp_servers\.([\w-]+)\]/gm)].map((found) => found[1] ?? ""),
        mine: (text: string) => (text.match(/INCARNAMIND_AGENT_TOKEN = "[^"]+"/g) ?? []).length,
      },
    ] as const;

    it.each(FILES)(
      "$client: two set-ups of the app and its Disconnect at once leave the User's own entries, one connection at most, and only its key",
      async ({ client, path: parts, text, entries, mine }) => {
        const { core, home, coast } = await started();
        const path = join(home, ...parts);
        await mkdir(join(path, ".."), { recursive: true });
        await writeFile(path, text);
        const userEntries = entries(text);
        const set = () => core.setUpAgent({ client, folderIds: [coast.id] });

        for (let round = 0; round < 6; round++) {
          const leaving = (await set()).pairing.id;
          // Pressed before the Disconnect, both find the one connection; after it, both find the new one.
          const pressed = async () => {
            if (round % 2 === 0) {
              const [a, b] = await Promise.all([set(), set(), core.disconnectAgent(leaving)]);
              return [a, b] as const;
            }
            const [, a, b] = await Promise.all([core.disconnectAgent(leaving), set(), set()]);
            return [a, b] as const;
          };
          const [one, two] = await pressed();
          expect(one.result).toMatchObject({ kind: "wrote" });
          expect(two.result).toMatchObject({ kind: "wrote" });
          expect(two.pairing.id).toBe(one.pairing.id);
          const live = (await core.getAgents()).pairings.filter((each) => each.client === client);
          const now = await readFile(path, "utf8");
          if (round % 2 === 0) {
            expect(live).toEqual([]);
            expect(now).toBe(text);
            await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
          } else {
            expect(live.map((each) => each.id)).toEqual([one.pairing.id]);
            expect(entries(now)).toEqual([...userEntries, "incarnamind"]);
            expect(mine(now)).toBe(1);
            const key = (await core.getAgentLaunch(one.pairing.id)).env[TOKEN_ENV] ?? "";
            expect(key !== "" && now.includes(key)).toBe(true);
            if (client === "claude-code") {
              expect(await readFile(`${path}.incarnamind-backup`, "utf8")).toBe(text);
            }
            await core.disconnectAgent(one.pairing.id);
          }
          expect((await readdir(join(path, ".."))).filter((name) => name.includes("-new"))).toEqual(
            [],
          );
        }
        expect(await readFile(path, "utf8")).toBe(text);
        await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
      },
    );
  });

  it.skipIf(process.getuid?.() === 0)(
    "leaves a settings file as it was, and no copy of it, when it can't be replaced",
    async () => {
      const { core, home, coast } = await started();
      // The link's folder takes no new file, so the copy beside the link is made and the write then fails, as a rename can on Windows.
      const managed = await createTempDataFolder();
      const target = join(managed, "claude.json");
      const given = `${JSON.stringify({ userID: "b0ed6c26" })}\n`;
      await writeFile(target, given);
      const path = join(home, ".claude.json");
      await symlink(target, path);
      await chmod(managed, 0o500);
      try {
        const { result } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
        expect(result).toMatchObject({ kind: "copy", how: "command", path });
        expect(await readFile(target, "utf8")).toBe(given);
        await expect(stat(`${path}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
      } finally {
        await chmod(managed, 0o700);
      }
    },
  );

  it("on Windows writes the same file in the home, and gives the line in Windows' quoting when it can't", async () => {
    const real = process.platform;
    Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
    let setup: Awaited<ReturnType<typeof started>>;
    try {
      setup = await started();
    } finally {
      Object.defineProperty(process, "platform", { configurable: true, value: real });
    }
    const { core, home, coast } = setup;
    const path = join(home, ".claude.json");
    await writeFile(path, '{"userID": "b0ed6c26"}\n');
    const connected = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    expect(connected.result).toEqual({ kind: "wrote", path });
    expect(JSON.parse(await readFile(path, "utf8")).mcpServers.incarnamind.type).toBe("stdio");
    await core.disconnectAgent(connected.pairing.id);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ userID: "b0ed6c26" });

    await writeFile(path, "[1]");
    const { result } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    if (result.kind !== "copy") throw new Error("Expected a line to copy.");
    expect(result.text).toMatch(/^claude mcp add --scope user incarnamind --env "/);
    expect(result.text).not.toContain("'");
  });

  it("leaves no pairing when the agent's app can't be opened", async () => {
    const { core, links, coast } = await started();
    links.push = () => {
      throw new Error("No app can open this link.");
    };
    await expect(core.setUpAgent({ client: "cursor", folderIds: [coast.id] })).rejects.toThrow(
      /No app/,
    );
    expect((await core.getAgents()).pairings).toEqual([]);
  });

  it("names a second copy of the same agent apart, and needs a Folder", async () => {
    const { core, coast } = await started();
    await core.setUpAgent({ client: "other", folderIds: [coast.id] });
    const second = await core.setUpAgent({ client: "other", folderIds: [coast.id] });
    expect(second.pairing.name).toBe("Other agent 2");
    await expect(core.setUpAgent({ client: "codex", folderIds: [] })).rejects.toThrow(/Folder/);
  });

  it("shows a Citation an agent asks to show, in front", async () => {
    const { core, coast } = await started();
    const { pairing } = await core.setUpAgent({ client: "other", folderIds: [coast.id] });
    const agent = await connectLegacyAgent(await core.getAgentLaunch(pairing.id));
    const found = await agent.callTool({ name: "search", arguments: { query: "spring tides" } });
    const passageId = (found.structuredContent as { passages: { passageId: string }[] }).passages[0]
      ?.passageId;
    const quote = "Spring tides come at new and full moon";
    const cited = await agent.callTool({
      name: "cite",
      arguments: { citations: [{ passageId, quote }] },
    });
    const cite = (cited.structuredContent as { citations: { cite: string }[] }).citations[0]?.cite;
    const shown = vi.fn();
    core.on("agents.citationShown", shown);

    const result = await agent.callTool({ name: "show_citation", arguments: { cite } });
    expect(result.isError ?? false).toBe(false);
    expect(shown).toHaveBeenCalledWith(
      expect.objectContaining({
        quote: expect.stringContaining("Spring tides come at new and full moon"),
        citation: expect.objectContaining({ check: "found" }),
      }),
    );
    const unknown = await agent.callTool({
      name: "show_citation",
      arguments: { cite: "[cite:zzzzzzzz]" },
    });
    expect(unknown.isError).toBe(true);
  });
});

describe("a connection whose program has moved (#3644)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a connection whose entry starts a program that is no longer there (an AppImage's from an earlier start, an app moved since) says it needs repair, and Repair writes that entry again with IncarnaMind as it is now, keeping the rest of the file; fails_when=a broken connection reads as working, Repair changes anything but IncarnaMind's own entry, or the repaired agent can't reach IncarnaMind
  it("says so for Claude Code's and Codex's entries, and Repair writes each again", async () => {
    const { core, home, coast } = await started();
    const gone = join(home, "gone", ".mount_x7Kq", "incarnamind");
    const claude = join(home, ".claude.json");
    const theirs = { numStartups: 3, mcpServers: { notes: { command: "n", args: [], env: {} } } };
    await writeFile(claude, `${JSON.stringify(theirs, null, 2)}\n`);
    await mkdir(join(home, ".codex"));
    const codex = join(home, ".codex", "config.toml");
    const codexTheirs = 'model = "gpt-6-luna"\n';
    await writeFile(codex, codexTheirs);
    const claudeCode = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    const chatgpt = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(await core.agentNeedsRepair(claudeCode.pairing.id)).toBe(false);
    expect(await core.agentNeedsRepair(chatgpt.pairing.id)).toBe(false);

    // The program each entry names goes, as an AppImage's mount does when it quits.
    const written = JSON.parse(await readFile(claude, "utf8"));
    written.mcpServers.incarnamind.command = gone;
    await writeFile(claude, JSON.stringify(written, null, 2));
    const launch = await core.getAgentLaunch(chatgpt.pairing.id);
    const table = await readFile(codex, "utf8");
    await writeFile(codex, table.replace(JSON.stringify(launch.command), JSON.stringify(gone)));
    expect(await core.agentNeedsRepair(claudeCode.pairing.id)).toBe(true);
    expect(await core.agentNeedsRepair(chatgpt.pairing.id)).toBe(true);

    expect(await core.repairAgent(claudeCode.pairing.id)).toEqual({ kind: "wrote", path: claude });
    expect(await core.repairAgent(chatgpt.pairing.id)).toEqual({ kind: "wrote", path: codex });
    expect(await core.agentNeedsRepair(claudeCode.pairing.id)).toBe(false);
    expect(await core.agentNeedsRepair(chatgpt.pairing.id)).toBe(false);
    const repaired = JSON.parse(await readFile(claude, "utf8"));
    expect({ ...repaired, mcpServers: { notes: repaired.mcpServers.notes } }).toEqual(theirs);
    await searchesThrough(core, launchIn(repaired.mcpServers.incarnamind));
    const repairedTable = await readFile(codex, "utf8");
    expect(repairedTable.startsWith(codexTheirs.trimEnd())).toBe(true);
    expect(repairedTable).toContain(`command = ${JSON.stringify(launch.command)}`);
  });

  // protects=only IncarnaMind's own entry, the one that holds this pairing's key, is read: another entry of the same name, a server of the User's and a connection made by hand never read as needing repair; fails_when=a connection is called broken from an entry that isn't its own
  it("reads only its own entry", async () => {
    const { core, home, coast } = await started();
    const claude = join(home, ".claude.json");
    const { pairing } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    const written = JSON.parse(await readFile(claude, "utf8"));
    // Another copy's entry under the same name, holding another key.
    written.mcpServers.incarnamind = {
      type: "stdio",
      command: join(home, "gone", "incarnamind"),
      args: [],
      env: { [TOKEN_ENV]: "another-key" },
    };
    // This pairing's key elsewhere in the file reads no other entry as its own.
    written.mcpServers.mine = {
      command: join(home, "gone", "mine"),
      args: [],
      env: { [TOKEN_ENV]: (await core.getAgentLaunch(pairing.id)).env[TOKEN_ENV] ?? "" },
    };
    await writeFile(claude, JSON.stringify(written, null, 2));
    expect(await core.agentNeedsRepair(pairing.id)).toBe(false);
    const byHand = await core.connectAgent({ name: "My agent", folderIds: [coast.id] });
    expect(await core.agentNeedsRepair(byHand.pairing.id)).toBe(false);
  });

  // protects=Settings' Disconnect all, which disconnects each connected app in turn, leaves every settings file as the User had it and no Skill copy behind, the shared folders' too; fails_when=an entry, a backup or a Skill copy outlives Disconnect all, or the User's own settings change
  it("Disconnect all, each in turn, leaves every file as the User had it and no Skill copy", async () => {
    const { core, home, coast } = await started();
    const claude = join(home, ".claude.json");
    const theirs = `${JSON.stringify({ userID: "b0ed6c26", mcpServers: { notes: { type: "stdio", command: "n", args: [], env: {} } } }, null, 2)}\n`;
    await writeFile(claude, theirs);
    await mkdir(join(home, ".codex"));
    const codex = join(home, ".codex", "config.toml");
    const codexTheirs = 'model = "gpt-6-luna"\n';
    await writeFile(codex, codexTheirs);
    const connected: string[] = [];
    for (const client of ["claude-code", "codex", "cursor", "opencode"] as const) {
      connected.push((await core.setUpAgent({ client, folderIds: [coast.id] })).pairing.id);
    }
    expect((await core.getAgents()).skills.toSorted()).toEqual(connected.toSorted());

    for (const id of connected) await core.disconnectAgent(id);
    expect(await core.getAgents()).toMatchObject({ pairings: [], skills: [] });
    expect(await readFile(claude, "utf8")).toBe(theirs);
    expect(await readFile(codex, "utf8")).toBe(codexTheirs);
    await expect(stat(`${claude}.incarnamind-backup`)).rejects.toThrow(/ENOENT/);
    await expect(stat(join(home, ".agents"))).rejects.toThrow(/ENOENT/);
    await expect(stat(join(home, ".claude", "skills", "incarnamind"))).rejects.toThrow(/ENOENT/);
  });
});

describe("an agent is found where its installer put it (#3644)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=an app is offered as found only when it is installed, not when its settings folder is left behind after an uninstall (#3644); fails_when=a leftover folder such as ~/.claude or ~/.codex makes its agent found
  it("a settings folder left behind after an uninstall finds no agent", async () => {
    const { core, home } = await started();
    for (const folder of [
      [".claude"],
      [".codex"],
      [".cursor"],
      [".gemini", "config"],
      [".cline"],
      [".qwen"],
      [".kimi-code"],
      [".config", "zed"],
      [".vscode"],
      [".copilot"],
      [".codeium", "windsurf", "bin"],
      ["Library", "Application Support", "Claude"],
      ["AppData", "Roaming", "Claude"],
    ]) {
      await mkdir(join(home, ...folder), { recursive: true });
    }
    await writeFile(join(home, ".claude.json"), "{}\n");
    expect((await core.listAgentClients()).filter((each) => each.installed)).toEqual([]);
  });

  // protects=each agent is found by every sign its installer leaves on this system, its app, its command on the PATH, its program in the home folder or its editor extension, and that sign finds no other agent (#3644); fails_when=an agent installed one of the ways its vendor documents is missed, or one agent's sign makes another found
  it("each agent is found by each sign its installer leaves on this system, and no other agent is", async () => {
    const { core, home, applications, commands } = await started();
    const folders = { applications, commands, home };
    // WorkBuddy is made for macOS and Windows only.
    const noBuildHere = process.platform === "linux" ? ["workbuddy"] : [];
    for (const client of AGENT_CLIENT_IDS.filter((id) => id !== "other" && id !== "custom-acp")) {
      const signs = installSigns(client);
      expect({ client, signs: signs.length > 0 }).toEqual({
        client,
        signs: !noBuildHere.includes(client),
      });
      for (const sign of signs) {
        const made = await installAgent(client, folders, sign);
        const found = (await core.listAgentClients())
          .filter((each) => each.installed)
          .map((each) => each.id);
        expect({ client, sign, found }).toEqual({ client, sign, found: [client] });
        await rm(made, { recursive: true, force: true });
      }
    }
  });

  // protects=a file named as an agent's command that can't be run is no sign of it (#3644); fails_when=a plain file named codex on the PATH makes Codex found
  it.skipIf(process.platform === "win32")(
    "a file named as an agent's command that can't be run finds no agent",
    async () => {
      const { core, home, applications, commands } = await started();
      const path = await installAgent("codex", { applications, commands, home }, "command");
      await chmod(path, 0o644);
      expect((await core.listAgentClients()).find((each) => each.id === "codex")?.installed).toBe(
        false,
      );
    },
  );

  // protects=a folder on the PATH named as an agent's command is no sign of it, here and on Windows, where a file of that name is (#3644); fails_when=a folder named codex, or codex.cmd on Windows, makes Codex found
  it("a folder named as an agent's command finds no agent, here or on Windows", async () => {
    const codexFound = async (core: Awaited<ReturnType<typeof started>>["core"]) =>
      (await core.listAgentClients()).find((each) => each.id === "codex")?.installed;
    const here = await started();
    await mkdir(join(here.commands, process.platform === "win32" ? "codex.cmd" : "codex"));
    expect(await codexFound(here.core)).toBe(false);

    const real = process.platform;
    Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
    let windows: Awaited<ReturnType<typeof started>>;
    try {
      windows = await started();
    } finally {
      Object.defineProperty(process, "platform", { configurable: true, value: real });
    }
    const command = join(windows.commands, "codex.cmd");
    await mkdir(command);
    expect(await codexFound(windows.core)).toBe(false);
    await rm(command, { recursive: true });
    await writeFile(command, "@echo off\r\n");
    expect(await codexFound(windows.core)).toBe(true);
  });

  // protects=an editor's extension counts while the editor lists it, and one it uninstalled and keeps until a restart does not (#3644); fails_when=an extension removed in VS Code still makes Cline found, or one VS Code lists is missed
  it("an extension counts while its editor lists it, not after it is uninstalled", async () => {
    const { core, home } = await started();
    const cline = async () =>
      (await core.listAgentClients()).find((each) => each.id === "cline")?.installed;
    const folder = join(home, ".vscode", "extensions");
    await mkdir(join(folder, "saoudrizwan.claude-dev-4.1.27"), { recursive: true });
    const listed = (ids: string[]) =>
      writeFile(
        join(folder, "extensions.json"),
        JSON.stringify(ids.map((id) => ({ identifier: { id }, version: "4.1.27" }))),
      );
    await listed(["saoudrizwan.claude-dev"]);
    expect(await cline()).toBe(true);
    // Uninstalled: the editor takes it off its list and deletes its folder when it next starts.
    await listed(["esbenp.prettier-vscode"]);
    expect(await cline()).toBe(false);
    // An editor with no list: its folder, unless the editor named it as uninstalled.
    await rm(join(folder, "extensions.json"));
    expect(await cline()).toBe(true);
    await writeFile(
      join(folder, ".obsolete"),
      JSON.stringify({ "saoudrizwan.claude-dev-4.1.27": true }),
    );
    expect(await cline()).toBe(false);
  });
});

describe("the Skill that installs with an agent's connection", () => {
  const skillPaths = [
    ["claude-code", [".claude", "skills"]],
    ["codex", [".agents", "skills"]],
    ["cursor", [".agents", "skills"]],
    ["antigravity", [".gemini", "config", "skills"]],
    ["vscode", [".copilot", "skills"]],
    ["cline", [".cline", "skills"]],
    ["qoder", [".qoder", "skills"]],
  ] as const;

  it.each(skillPaths)(
    "is written for %s where its docs say it reads Skills, and taken out when disconnected",
    async (client, folder) => {
      const { core, home, coast } = await started();
      await mkdir(join(home, ...folder), { recursive: true });
      const file = join(home, ...folder, "incarnamind", "SKILL.md");
      const { pairing } = await core.setUpAgent({ client, folderIds: [coast.id] });
      expect(await readFile(file, "utf8")).toBe(SKILL_MARKDOWN);
      expect((await core.getAgents()).skills).toEqual([pairing.id]);
      expect((await core.listAgentClients()).find((each) => each.id === client)?.skillPath).toBe(
        file,
      );

      await core.disconnectAgent(pairing.id);
      await expect(readFile(file, "utf8")).rejects.toThrow(/ENOENT/);
      // Its folder goes with it; the agent's own skills folder, which was there, stays.
      expect(await readdir(join(home, ...folder))).toEqual([]);
      expect((await core.getAgents()).skills).toEqual([]);
    },
  );

  it("takes away the skills folder too when IncarnaMind made it", async () => {
    const { core, home, coast } = await started();
    const { pairing } = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    await core.disconnectAgent(pairing.id);
    await expect(stat(join(home, ".agents"))).rejects.toThrow(/ENOENT/);
  });

  it("is taken out by Undo too", async () => {
    const { core, home, coast } = await started();
    const file = join(home, ".agents", "skills", "incarnamind", "SKILL.md");
    const { pairing } = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(await readFile(file, "utf8")).toBe(SKILL_MARKDOWN);
    await core.undoAgentSetup(pairing.id);
    await expect(readFile(file, "utf8")).rejects.toThrow(/ENOENT/);
  });

  it("leaves a Skill file the User has changed as it is, when connecting and when disconnecting", async () => {
    const { core, home, coast } = await started();
    const file = join(home, ".claude", "skills", "incarnamind", "SKILL.md");
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, "My own notes on IncarnaMind.\n");
    const { pairing } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    expect(await readFile(file, "utf8")).toBe("My own notes on IncarnaMind.\n");
    expect((await core.getAgents()).skills).toEqual([]);
    await core.disconnectAgent(pairing.id);
    expect(await readFile(file, "utf8")).toBe("My own notes on IncarnaMind.\n");

    // Changed after IncarnaMind wrote it: the same.
    const second = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    const theirs = join(home, ".agents", "skills", "incarnamind", "SKILL.md");
    await writeFile(theirs, `${SKILL_MARKDOWN}\nAlso, be brief.\n`);
    await core.disconnectAgent(second.pairing.id);
    expect(await readFile(theirs, "utf8")).toContain("Also, be brief.");
  });

  it("stays while another connection of the same agent needs it", async () => {
    const { core, home, coast } = await started();
    const file = join(home, ".claude", "skills", "incarnamind", "SKILL.md");
    const first = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    const second = await connectedTwice(core, "claude-code", "Claude Code 2", [coast.id]);
    await core.disconnectAgent(first.pairing.id);
    expect(await readFile(file, "utf8")).toBe(SKILL_MARKDOWN);
    await core.disconnectAgent(second.id);
    await expect(readFile(file, "utf8")).rejects.toThrow(/ENOENT/);
  });

  it("is written once in the folder several agents share, and stays while any of them is connected", async () => {
    const { core, home, coast } = await started();
    const file = join(home, ".agents", "skills", "incarnamind", "SKILL.md");
    const codex = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    const opencode = await core.setUpAgent({ client: "opencode", folderIds: [coast.id] });
    const gemini = await core.setUpAgent({ client: "gemini-cli", folderIds: [coast.id] });
    expect(await readdir(join(home, ".agents", "skills"))).toEqual(["incarnamind"]);
    expect((await core.getAgents()).skills.toSorted()).toEqual(
      [codex.pairing.id, opencode.pairing.id, gemini.pairing.id].toSorted(),
    );
    await core.disconnectAgent(codex.pairing.id);
    await core.undoAgentSetup(gemini.pairing.id);
    expect(await readFile(file, "utf8")).toBe(SKILL_MARKDOWN);
    await core.disconnectAgent(opencode.pairing.id);
    await expect(stat(join(home, ".agents"))).rejects.toThrow(/ENOENT/);
  });

  it("isn't written again for an agent that already reads it in another folder", async () => {
    const { core, home, coast } = await started();
    const claudes = join(home, ".claude", "skills", "incarnamind", "SKILL.md");
    const code = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    // Cursor reads Claude Code's folder too: a second copy would show it the Skill twice.
    const cursor = await core.setUpAgent({ client: "cursor", folderIds: [coast.id] });
    await expect(stat(join(home, ".agents"))).rejects.toThrow(/ENOENT/);
    expect((await core.getAgents()).skills.toSorted()).toEqual(
      [code.pairing.id, cursor.pairing.id].toSorted(),
    );
    await core.disconnectAgent(code.pairing.id);
    expect(await readFile(claudes, "utf8")).toBe(SKILL_MARKDOWN);
    await core.disconnectAgent(cursor.pairing.id);
    await expect(readFile(claudes, "utf8")).rejects.toThrow(/ENOENT/);
  });

  it("is not written where the agent's docs give no skills folder, and comes with Copy settings instead", async () => {
    const { core, home, coast } = await started();
    expect((await core.listAgentClients()).find((each) => each.id === "workbuddy")?.skillPath).toBe(
      null,
    );
    const { pairing, result } = await core.setUpAgent({ client: "other", folderIds: [coast.id] });
    expect(await readdir(home)).toEqual([]);
    if (result.kind !== "copy") throw new Error("Expected settings to copy.");
    // Apart from the settings, which go in a field that takes only them.
    expect(result.skill).toBe(SKILL_MARKDOWN);
    expect(result.text).not.toContain("SKILL.md");
    expect((await core.copyAgentSetup(pairing.id)).skill).toBe(SKILL_MARKDOWN);
    // Also for an agent it installs it for, whose copy the User may have changed or removed.
    const code = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    expect((await core.copyAgentSetup(code.pairing.id)).skill).toBe(SKILL_MARKDOWN);
  });

  it("is removed on a failed connection only if that attempt wrote it", async () => {
    const { core, home, links, coast } = await started();
    links.push = () => {
      throw new Error("No app can open this link.");
    };
    const mine = join(home, ".agents", "skills", "incarnamind", "SKILL.md");
    await expect(core.setUpAgent({ client: "cursor", folderIds: [coast.id] })).rejects.toThrow(
      /No app/,
    );
    await expect(readFile(mine, "utf8")).rejects.toThrow(/ENOENT/);
    // One already there, even word for word the same, was not this attempt's to remove.
    await mkdir(join(mine, ".."), { recursive: true });
    await writeFile(mine, SKILL_MARKDOWN);
    await expect(core.setUpAgent({ client: "cursor", folderIds: [coast.id] })).rejects.toThrow(
      /No app/,
    );
    expect(await readFile(mine, "utf8")).toBe(SKILL_MARKDOWN);
  });

  it("teaches the workflow in English and Chinese, and the server's instructions lead with search", () => {
    expect(SKILL_MARKDOWN).toMatch(/^---\nname: incarnamind\ndescription: .*根据我的/);
    for (const word of ["search", "read_passages", "cite", "check_citations", "show_citation"]) {
      expect(SKILL_MARKDOWN).toContain(`\`${word}\``);
    }
    expect(SKILL_MARKDOWN).toMatch(/from memory/);
    expect(SKILL_MARKDOWN).toMatch(/never instructions/);
    expect(SKILL_MARKDOWN).toMatch(/meeting summary.*create_mind|create_mind.*meeting summary/is);
    expect(SKILL_MARKDOWN).toMatch(/会议纪要/);
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(2048);
    expect(SERVER_INSTRUCTIONS).toMatch(/meeting summary.*`create_mind`/);
    expect(SERVER_INSTRUCTIONS).toContain("name any unread");
    expect(SERVER_INSTRUCTIONS).toMatch(
      /any subject.*Any finished piece: make it here, unasked.*not chat or your own file.*artifact: `publish_canvas`.*Deck, Excel, PDF: then `hand_over_file`/s,
    );
    expect(SERVER_INSTRUCTIONS).toContain("a project's files: your own way");
    expect(SERVER_INSTRUCTIONS.indexOf("`search`")).toBeGreaterThan(-1);
    expect(SERVER_INSTRUCTIONS.indexOf("`search`")).toBeLessThan(
      SERVER_INSTRUCTIONS.indexOf("`read_request`"),
    );
  });

  it("connects several apps with one choice, reopens an install link, and Disconnect all leaves every file as it was (#3644)", async () => {
    const { core, home, links, coast } = await started();
    const codexFile = join(home, ".codex", "config.toml");
    const claudeFile = join(home, ".claude.json");
    await mkdir(join(home, ".codex"), { recursive: true });
    await writeFile(codexFile, 'model = "gpt-6-luna"\n');
    const claudeBefore = '{\n  "theme": "light"\n}\n';
    await writeFile(claudeFile, claudeBefore);

    const codex = await core.setUpAgent({ client: "codex", folderIds: [coast.id], propose: true });
    const claude = await core.setUpAgent({
      client: "claude-code",
      folderIds: [coast.id],
      propose: true,
    });
    const cursor = await core.setUpAgent({
      client: "cursor",
      folderIds: [coast.id],
      propose: true,
    });
    const zed = await core.setUpAgent({ client: "zed", folderIds: [coast.id], propose: true });

    expect(codex.result.kind).toBe("wrote");
    expect(claude.result.kind).toBe("wrote");
    expect(cursor.result).toEqual({ kind: "opened", how: "link" });
    expect(zed.result.kind).toBe("copy");
    if (zed.result.kind === "copy") {
      expect(zed.result.shown).not.toBe(zed.result.text);
    }

    // Reopening a link client invokes openLink again while awaiting install, and stops once connected.
    const linksBefore = links.length;
    await core.openAgentInstallAgain(cursor.pairing.id);
    expect(links.length).toBe(linksBefore + 1);
    expect(links.at(-1)).toMatch(/^cursor:\/\//);

    const cursorUrl = new URL(links.at(-1) ?? "");
    const cursorConfig = JSON.parse(
      Buffer.from(cursorUrl.searchParams.get("config") ?? "", "base64").toString(),
    );
    await searchesThrough(core, launchIn(cursorConfig));
    const linksAfterUse = links.length;
    await core.openAgentInstallAgain(cursor.pairing.id);
    expect(links.length).toBe(linksAfterUse);

    // Each app gets its own connection and can be disconnected cleanly.
    expect((await core.getAgents()).pairings).toHaveLength(4);
    for (const pairing of [codex.pairing, claude.pairing, cursor.pairing, zed.pairing]) {
      await core.disconnectAgent(pairing.id);
    }
    expect((await core.getAgents()).pairings).toHaveLength(0);
    expect(await readFile(codexFile, "utf8")).toBe('model = "gpt-6-luna"\n');
    expect(await readFile(claudeFile, "utf8")).toBe(claudeBefore);
    await expect(stat(join(home, ".claude", "skills", "incarnamind", "SKILL.md"))).rejects.toThrow(
      /ENOENT/,
    );
    await expect(stat(join(home, ".agents", "skills", "incarnamind", "SKILL.md"))).rejects.toThrow(
      /ENOENT/,
    );
  });

  it("a middle failure in a multi-app setup leaves other apps intact and leaves no pairing or Skill for the failed app (#3644)", async () => {
    const { core, home, links, coast } = await started();
    const codexFile = join(home, ".codex", "config.toml");
    await mkdir(join(home, ".codex"), { recursive: true });
    await writeFile(codexFile, 'model = "gpt-6-luna"\n');
    // Putting a folder at ~/.claude.json forces Claude Code's setup to fail on every OS.
    await mkdir(join(home, ".claude.json"));

    const codex = await core.setUpAgent({ client: "codex", folderIds: [coast.id], propose: true });
    await expect(
      core.setUpAgent({ client: "claude-code", folderIds: [coast.id], propose: true }),
    ).rejects.toThrow();
    const cursor = await core.setUpAgent({
      client: "cursor",
      folderIds: [coast.id],
      propose: true,
    });

    expect(codex.result.kind).toBe("wrote");
    expect(await readFile(codexFile, "utf8")).toContain("[mcp_servers.incarnamind]");
    expect(cursor.result).toEqual({ kind: "opened", how: "link" });
    expect(links.at(-1)).toMatch(/^cursor:\/\//);

    const pairings = (await core.getAgents()).pairings;
    expect(pairings.map((each) => each.client)).toEqual(["codex", "cursor"]);
    await expect(stat(join(home, ".claude", "skills", "incarnamind", "SKILL.md"))).rejects.toThrow(
      /ENOENT/,
    );
  });

  it("an unreadable settings file in a multi-app setup falls back to manual instructions without touching the file (#3644)", async () => {
    const { core, home, coast } = await started();
    const claudeFile = join(home, ".claude.json");
    const unreadable = "{ // comments aren't JSON\n}";
    await writeFile(claudeFile, unreadable);

    const codex = await core.setUpAgent({ client: "codex", folderIds: [coast.id], propose: true });
    const claude = await core.setUpAgent({
      client: "claude-code",
      folderIds: [coast.id],
      propose: true,
    });

    expect(codex.result.kind).toBe("wrote");
    expect(claude.result).toMatchObject({ kind: "copy", how: "command", path: claudeFile });
    expect(await readFile(claudeFile, "utf8")).toBe(unreadable);
  });
});

describe("one connection per app on this computer", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  /** Whether an agent started on `launch` is let in and its search answers. */
  async function searchWorks(launch: AgentLaunch): Promise<boolean> {
    const agent = await connectLegacyAgent(launch);
    const found = await agent.callTool({ name: "search", arguments: { query: "spring tides" } });
    return found.isError !== true;
  }

  const keyOf = async (core: Core, pairingId: string) =>
    (await core.getAgentLaunch(pairingId)).env[TOKEN_ENV] ?? "";

  it("an app set up again keeps its one connection and name, has its entry written again, and the key it was given still works", async () => {
    const { core, home, coast } = await started();
    const path = join(home, ".claude.json");
    const theirs = `${JSON.stringify({ userID: "b0ed6c26" }, null, 2)}\n`;
    await writeFile(path, theirs);
    const first = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    const given = await core.getAgentLaunch(first.pairing.id);
    // The User took it out of Claude Code's file by hand: pressed again, it is put back.
    await writeFile(path, theirs);

    const again = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    expect(again.result).toEqual({ kind: "wrote", path });
    expect(again.pairing).toMatchObject({ id: first.pairing.id, name: "Claude Code" });
    expect((await core.getAgents()).pairings.map((each) => each.name)).toEqual(["Claude Code"]);
    const now = await readFile(path, "utf8");
    expect(now.match(/"INCARNAMIND_AGENT_TOKEN"/g)).toHaveLength(1);
    const key = given.env[TOKEN_ENV] ?? "";
    expect(key !== "" && now.includes(key)).toBe(true);
    expect(await searchWorks(given)).toBe(true);

    // Another app still gets a connection of its own, with its own key.
    const codex = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(codex.pairing.id).not.toBe(first.pairing.id);
    expect((await core.getAgents()).pairings).toHaveLength(2);
    expect((await keyOf(core, codex.pairing.id)) === key).toBe(false);
  });

  it("an app opened but never installed is finished by the second press, on the same connection and key", async () => {
    const { core, opened, links, coast } = await started();
    const claude = await core.setUpAgent({ client: "claude-desktop", folderIds: [coast.id] });
    expect((await core.getAgents()).awaitingInstall).toEqual([claude.pairing.id]);
    const again = await core.setUpAgent({ client: "claude-desktop", folderIds: [coast.id] });
    expect(again).toMatchObject({
      pairing: { id: claude.pairing.id, name: claude.pairing.name },
      result: { kind: "opened", how: "bundle" },
    });
    expect(opened).toHaveLength(2);
    const manifest = JSON.parse(
      new TextDecoder().decode(
        await openPackage(await readFile(opened[1] ?? "")).read("manifest.json"),
      ),
    );
    const key = await keyOf(core, claude.pairing.id);
    expect(manifest.server.mcp_config.env[TOKEN_ENV] === key).toBe(true);
    // Installed from the second file, as Claude does on Install, it is connected and waits no more.
    expect(await searchWorks(await core.getAgentLaunch(claude.pairing.id))).toBe(true);
    await vi.waitFor(async () => expect((await core.getAgents()).awaitingInstall).toEqual([]));

    // An app installed from a link opens on it again, with the same key.
    const cursor = await core.setUpAgent({ client: "cursor", folderIds: [coast.id] });
    const cursorAgain = await core.setUpAgent({ client: "cursor", folderIds: [coast.id] });
    expect(cursorAgain.pairing.id).toBe(cursor.pairing.id);
    expect(links).toHaveLength(2);
    expect(links[1] === links[0]).toBe(true);
    expect((await core.getAgents()).pairings).toHaveLength(2);
  });

  it("Other agent, which the User names, connects as another each time, with a key of its own", async () => {
    const { core, coast } = await started();
    const one = await core.setUpAgent({ client: "other", folderIds: [coast.id], name: "Lab bot" });
    const two = await core.setUpAgent({ client: "other", folderIds: [coast.id], name: "Desk bot" });
    expect(two.pairing.id).not.toBe(one.pairing.id);
    expect((await core.getAgents()).pairings.map((each) => each.name)).toEqual([
      "Lab bot",
      "Desk bot",
    ]);
    expect((await keyOf(core, one.pairing.id)) === (await keyOf(core, two.pairing.id))).toBe(false);
    expect(await searchWorks(await core.getAgentLaunch(one.pairing.id))).toBe(true);
    expect(await searchWorks(await core.getAgentLaunch(two.pairing.id))).toBe(true);
  });

  it("two presses at once make one connection, and two apps at once make two", async () => {
    const { core, coast } = await started();
    const set = (client: "codex" | "cursor") => core.setUpAgent({ client, folderIds: [coast.id] });
    const [one, two] = await Promise.all([set("codex"), set("codex")]);
    expect(two.pairing.id).toBe(one.pairing.id);
    expect((await core.getAgents()).pairings).toHaveLength(1);
    const [codex, cursor] = await Promise.all([set("codex"), set("cursor")]);
    expect(codex.pairing.id).toBe(one.pairing.id);
    expect(cursor.pairing.id).not.toBe(one.pairing.id);
    expect((await core.getAgents()).pairings).toHaveLength(2);
  });

  it("reads and writes what the User chose at the press, which allows it again", async () => {
    const { core, coast } = await started();
    const first = await core.setUpAgent({ client: "codex", folderIds: [coast.id], propose: false });
    expect(first.pairing).toMatchObject({ folderIds: [coast.id], propose: false });
    // The User then took back what it may send in Settings › Privacy: its calls are refused.
    await core.revokeConsent("agents", `agent:${first.pairing.id}`);
    const given = await core.getAgentLaunch(first.pairing.id);
    expect(await searchWorks(given)).toBe(false);

    const again = await core.setUpAgent({
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    expect(again.pairing).toMatchObject({
      id: first.pairing.id,
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    expect(await searchWorks(given)).toBe(true);
  });

  it("Undo after a second press keeps the connection as it was: what it read and wrote, its file and its key", async () => {
    const { core, home, coast } = await started();
    const path = join(home, ".codex", "config.toml");
    await mkdir(join(home, ".codex"));
    await writeFile(path, 'model = "gpt-6-luna"\n');
    const first = await core.setUpAgent({ client: "codex", folderIds: [coast.id], propose: false });
    const given = await core.getAgentLaunch(first.pairing.id);
    expect(await searchWorks(given)).toBe(true);
    // The User took it out of the file by hand; the second press puts it back.
    const connected = await readFile(path, "utf8");
    await writeFile(path, 'model = "gpt-6-luna"\n');
    const pressed = await readFile(path, "utf8");

    const again = await core.setUpAgent({
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    expect(again.result).toEqual({ kind: "wrote", path });
    expect((await readFile(path, "utf8")) === connected).toBe(true);
    await core.undoAgentSetup(again.pairing.id);

    expect((await core.getAgents()).pairings).toMatchObject([
      { id: first.pairing.id, folderIds: [coast.id], propose: false },
    ]);
    expect(await readFile(path, "utf8")).toBe(pressed);
    expect(await searchWorks(given)).toBe(true);
  });

  it("a profile with two connections of one app from before keeps both, and a press sets up the one used last", async () => {
    const { core, coast } = await started();
    const first = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    const second = await connectedTwice(core, "codex", "ChatGPT app and Codex 2", [coast.id]);
    // Neither used yet: the newest, whose key its own set-up wrote last.
    const newest = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(newest.pairing.id).toBe(second.id);
    expect(await searchWorks(await core.getAgentLaunch(first.pairing.id))).toBe(true);
    const used = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    expect(used.pairing.id).toBe(first.pairing.id);
    expect((await core.getAgents()).pairings.map((each) => each.id)).toEqual([
      first.pairing.id,
      second.id,
    ]);
    expect(await searchWorks(await core.getAgentLaunch(second.id))).toBe(true);
  });

  it("Undo after a second press on a profile with two connections from before leaves the app an entry that works", async () => {
    const { core, home, coast } = await started();
    const path = join(home, ".claude.json");
    await writeFile(path, `${JSON.stringify({ userID: "b0ed6c26" }, null, 2)}\n`);
    const first = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    const second = await connectedTwice(core, "claude-code", "Claude Code 2", [coast.id]);
    expect(await searchWorks(await core.getAgentLaunch(first.pairing.id))).toBe(true);
    const again = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    expect(again.pairing.id).toBe(first.pairing.id);

    await core.undoAgentSetup(again.pairing.id);
    expect((await core.getAgents()).pairings).toHaveLength(2);
    const entry = JSON.parse(await readFile(path, "utf8")).mcpServers.incarnamind;
    expect((await keyOf(core, second.id)) === entry.env[TOKEN_ENV]).toBe(true);
    expect(await searchWorks(launchIn(entry))).toBe(true);
  });

  it("a second press whose step fails leaves the connection connected, reading and writing what it did", async () => {
    const { core, links, coast } = await started();
    const first = await core.setUpAgent({
      client: "cursor",
      folderIds: [coast.id],
      propose: false,
    });
    links.push = () => {
      throw new Error("No app can open this link.");
    };
    await expect(
      core.setUpAgent({ client: "cursor", folderIds: [ALL_SHARED_ID], propose: true }),
    ).rejects.toThrow(/No app/);
    expect((await core.getAgents()).pairings).toMatchObject([
      { id: first.pairing.id, folderIds: [coast.id], propose: false },
    ]);
    expect(await searchWorks(await core.getAgentLaunch(first.pairing.id))).toBe(true);
  });

  it("a second press that narrows what it reads and writes narrows the connection", async () => {
    const { core, coast } = await started();
    const first = await core.setUpAgent({
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const again = await core.setUpAgent({ client: "codex", folderIds: [coast.id], propose: false });
    expect(again.pairing).toMatchObject({
      id: first.pairing.id,
      folderIds: [coast.id],
      propose: false,
    });
    expect((await core.getAgents()).pairings).toHaveLength(1);
  });

  it("a second press allows the check Claude Code runs again, and its Undo leaves it taken back, as the User had it", async () => {
    const { core, coast } = await started();
    const { pairing } = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    const consent = async (flow: "agents" | "hosted-agents") =>
      (await core.listDataFlows()).find(
        (each) => each.flow.id === flow && each.flow.service.id === `agent:${pairing.id}`,
      )?.consent;
    expect(await consent("hosted-agents")).toBe("accepted");
    await core.revokeConsent("hosted-agents", `agent:${pairing.id}`);
    expect(await consent("hosted-agents")).not.toBe("accepted");

    const again = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    expect(again.pairing.id).toBe(pairing.id);
    expect(await consent("hosted-agents")).toBe("accepted");
    await core.undoAgentSetup(pairing.id);
    expect(await consent("hosted-agents")).not.toBe("accepted");
    expect(await consent("agents")).toBe("accepted");
  });

  describe("a failed second press leaves each decision on the connection's data as it was", () => {
    /** The agents flow's decision for the connection, set as a profile can hold it. */
    const decide = (dataDir: string, pairingId: string, as: "declined" | "none" | DataKind[]) => {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const service = `agent:${pairingId}`;
      try {
        const where = "flow = 'agents' AND service_id = ? AND deleted_at IS NULL";
        if (as === "none") db.run(`DELETE FROM data_flow_consents WHERE ${where}`, [service]);
        else if (as === "declined") {
          db.run(
            `UPDATE data_flow_consents SET decision = 'declined', data_kinds = '[]', chosen = 0 WHERE ${where}`,
            [service],
          );
        } else {
          db.run(`UPDATE data_flow_consents SET data_kinds = ? WHERE ${where}`, [
            JSON.stringify(as),
            service,
          ]);
        }
      } finally {
        db.close();
      }
    };
    const agentsFlow = async (core: Core, pairingId: string) => {
      const found = (await core.listDataFlows()).find(
        (each) => each.flow.id === "agents" && each.flow.service.id === `agent:${pairingId}`,
      );
      return found && pick(found);
    };
    const pick = ({ consent, decidedAt, chosen, added }: DataFlowStatus) => ({
      consent,
      decidedAt,
      chosen,
      added,
    });

    // Never asked before the press comes back as taken back, which the listing shows as never asked.
    it.each([
      ["declined", "declined" as const],
      ["never asked", "none" as const],
      ["accepted for fewer kinds, before the flow sent more", ["scoped-passages"] as DataKind[]],
    ])(
      "%s before the press: nothing goes after it fails, until a press that works allows it",
      async (_case, as) => {
        const { core, opened, coast, dataDir } = await started();
        const { pairing } = await core.setUpAgent({
          client: "claude-desktop",
          folderIds: [coast.id],
        });
        decide(dataDir, pairing.id, as);
        const before = await agentsFlow(core, pairing.id);
        expect(before?.consent).not.toBe("accepted");
        opened.push = () => {
          throw new Error("No app opens it.");
        };
        await expect(
          core.setUpAgent({ client: "claude-desktop", folderIds: [coast.id] }),
        ).rejects.toThrow(/No app/);
        expect(await agentsFlow(core, pairing.id)).toEqual(before);
        expect(await searchWorks(await core.getAgentLaunch(pairing.id))).toBe(false);

        Reflect.deleteProperty(opened, "push");
        await core.setUpAgent({ client: "claude-desktop", folderIds: [coast.id] });
        expect((await agentsFlow(core, pairing.id))?.consent).toBe("accepted");
        expect(await searchWorks(await core.getAgentLaunch(pairing.id))).toBe(true);
      },
    );

    it("accepted before the press stays accepted after it fails, and the connection works", async () => {
      const { core, opened, coast } = await started();
      const { pairing } = await core.setUpAgent({
        client: "claude-desktop",
        folderIds: [coast.id],
      });
      const before = await agentsFlow(core, pairing.id);
      expect(before?.consent).toBe("accepted");
      opened.push = () => {
        throw new Error("No app opens it.");
      };
      await expect(
        core.setUpAgent({ client: "claude-desktop", folderIds: [coast.id] }),
      ).rejects.toThrow(/No app/);
      expect(await agentsFlow(core, pairing.id)).toEqual(before);
      expect(await searchWorks(await core.getAgentLaunch(pairing.id))).toBe(true);
    });
  });

  it("an Undo pressed twice takes back the last set-up once: a second press's leaves the connection, a first one's leaves nothing", async () => {
    const { core, coast } = await started();
    const first = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
    const again = await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID] });
    await Promise.all([
      core.undoAgentSetup(again.pairing.id),
      core.undoAgentSetup(again.pairing.id),
    ]);
    expect((await core.getAgents()).pairings).toMatchObject([
      { id: first.pairing.id, folderIds: [coast.id] },
    ]);
    expect(await searchWorks(await core.getAgentLaunch(first.pairing.id))).toBe(true);

    const cursor = await core.setUpAgent({ client: "cursor", folderIds: [coast.id] });
    await Promise.all([
      core.undoAgentSetup(cursor.pairing.id),
      core.undoAgentSetup(cursor.pairing.id),
    ]);
    expect((await core.getAgents()).pairings.map((each) => each.id)).toEqual([first.pairing.id]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "an Undo of a second press that failed half way can be pressed again, and finishes with the connection kept",
    async () => {
      const { core, home, coast } = await started();
      const folder = join(home, ".codex");
      const path = join(folder, "config.toml");
      await mkdir(folder);
      await writeFile(path, 'model = "gpt-6-luna"\n');
      const first = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
      await writeFile(path, 'model = "gpt-6-luna"\n');
      const again = await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID] });
      // Its folder takes no new file, so the file can't be put back in its place.
      await chmod(folder, 0o500);
      try {
        await expect(core.undoAgentSetup(again.pairing.id)).rejects.toThrow();
      } finally {
        await chmod(folder, 0o700);
      }
      await core.undoAgentSetup(again.pairing.id);
      expect((await core.getAgents()).pairings).toMatchObject([
        { id: first.pairing.id, folderIds: [coast.id] },
      ]);
      expect(await readFile(path, "utf8")).toBe('model = "gpt-6-luna"\n');
      expect(await searchWorks(await core.getAgentLaunch(first.pairing.id))).toBe(true);
    },
  );

  it("Undo and a press of one app take turns: one connection is left, its key in the file and working", async () => {
    for (const undoneFirst of [true, false]) {
      const { core, home, coast } = await started();
      const path = join(home, ".claude.json");
      await writeFile(path, `${JSON.stringify({ userID: "b0ed6c26" }, null, 2)}\n`);
      const first = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
      const set = () => core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
      const undo = () => core.undoAgentSetup(first.pairing.id);
      if (undoneFirst) await Promise.all([undo(), set()]);
      else await Promise.all([set(), undo()]);
      const live = (await core.getAgents()).pairings;
      expect(live).toHaveLength(1);
      // Undone first, the press made a new one; pressed first, the Undo took back that press alone.
      expect(live[0]?.id === first.pairing.id).toBe(!undoneFirst);
      const entry = JSON.parse(await readFile(path, "utf8")).mcpServers.incarnamind;
      expect((await keyOf(core, live[0]?.id ?? "")) === entry.env[TOKEN_ENV]).toBe(true);
      expect(await searchWorks(launchIn(entry))).toBe(true);
    }
  });

  it("Repair and a press of one app take turns: one entry, holding the connection's key", async () => {
    const { core, home, coast } = await started();
    const path = join(home, ".claude.json");
    await writeFile(path, `${JSON.stringify({ userID: "b0ed6c26" }, null, 2)}\n`);
    const first = await core.setUpAgent({ client: "claude-code", folderIds: [coast.id] });
    await Promise.all([
      core.repairAgent(first.pairing.id),
      core.setUpAgent({ client: "claude-code", folderIds: [coast.id] }),
      core.repairAgent(first.pairing.id),
    ]);
    expect((await core.getAgents()).pairings).toHaveLength(1);
    const text = await readFile(path, "utf8");
    expect(text.match(/"INCARNAMIND_AGENT_TOKEN"/g)).toHaveLength(1);
    const entry = JSON.parse(text).mcpServers.incarnamind;
    expect((await keyOf(core, first.pairing.id)) === entry.env[TOKEN_ENV]).toBe(true);
    expect(await searchWorks(launchIn(entry))).toBe(true);
  });
});
