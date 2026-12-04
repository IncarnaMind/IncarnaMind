/**
 * Tick-to-use for found command-line AI programs (PR 1 addition):
 * - PATH + login-shell PATH + version-manager/install dir discovery finds programs without restart;
 * - ticking a program records full consent and creates its pairing inside IncarnaMind with ZERO
 *   settings files written and ZERO Skills installed in temp HOME;
 * - running a Note conversation with a fake fixture works at once and leaves HOME untouched;
 * - unticking takes consent away;
 * - the optional external step writes settings + Skill with its own Undo and Disconnect, and an
 *   existing user's external setup is never removed by unticking.
 */
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { cliSearchFolders, normalizePathEntry } from "../../src/core/agents/cliPresence";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const CLAUDE_SETTINGS_BEFORE = '{"theme":"dark"}\n';
const CODEX_SETTINGS_BEFORE = 'model = "gpt-6-luna"\n';

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function fakeRunner() {
  const runs: { client: OwnAiClient; prompt: string; serverEnv: Record<string, string> }[] = [];
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    run: async (request) => {
      runs.push({
        client: request.client,
        prompt: request.prompt,
        serverEnv: { ...request.server.env },
      });
      return { kind: "finished", reply: `Answered by ${request.client}.` };
    },
    purge: async () => true,
  };
  return { adapter, runs };
}

async function setupEnv() {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const shim = await buildAgentShim();
  const run = fakeRunner();

  await writeFile(join(home, ".claude.json"), CLAUDE_SETTINGS_BEFORE);
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(join(home, ".codex", "config.toml"), CODEX_SETTINGS_BEFORE);

  const core = startCore(dataDir, {
    paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
    ownAi: run.adapter,
    agents: {
      ...(await agentsAdapter(dataDir)),
      shimScript: shim,
      applications: [applications],
      commandFolders: async () => [commands],
      openLink: async () => undefined,
    },
    shell: {
      openPath: async () => undefined,
      showItemInFolder: () => undefined,
    },
  });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Harbour.md",
      "# Harbour\n\nThe ferry carried 212,000 riders.\n",
    ),
  ]);
  if (!doc) throw new Error("Document was not added.");
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  const note = await core.createMind({ title: "Ferry note", folderId: folder.id });

  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));
  const consentAsked: string[] = [];
  core.on("consent.requested", (req) => consentAsked.push(req.flow.id));
  const waitForTurns = async (count: number) => {
    await expect
      .poll(() => turns.filter((each) => each.state !== "working").length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(count);
  };

  return { core, home, commands, folder, note, run, turns, consentAsked, waitForTurns };
}

describe("PATH + login-shell PATH presence discovery (Orca model)", () => {
  // protects=cliSearchFolders merges login-shell PATH, process PATH, nvm/version-manager bins, and standard install dirs without duplicates, strips Windows quotes, and discovers a program installed later without restart; fails_when=a program on process PATH or installed after startup goes undetected
  it("merges login-shell PATH, process PATH, and version-manager directories and detects late installs without restart", async () => {
    const home = await createTempDataFolder();
    const nvmBin = join(home, ".nvm", "versions", "node", "v24.5.0", "bin");
    await mkdir(nvmBin, { recursive: true });
    await mkdir(join(home, ".nvm", "alias"), { recursive: true });
    await writeFile(join(home, ".nvm", "alias", "default"), "24\n");

    const folders = await cliSearchFolders({
      shellEnv: { PATH: "/shell/bin:/shared/bin" },
      processEnv: { PATH: "/shared/bin:/proc/bin" },
      platform: "darwin",
      home,
    });
    expect(folders.slice(0, 4)).toEqual(["/shell/bin", "/shared/bin", "/proc/bin", nvmBin]);
    expect(folders).toContain(join(home, ".local", "bin"));
    expect(folders).toContain(join(home, ".opencode", "bin"));
    expect(folders).toContain("/opt/homebrew/bin");
    expect(normalizePathEntry("win32", ' "C:\\Program Files\\Codex\\bin" ')).toBe(
      "C:\\Program Files\\Codex\\bin",
    );

    const { core, commands } = await setupEnv();
    const before = await core.listAgentClients();
    expect(before.find((c) => c.id === "opencode")?.noteConversationReady).toBe(false);

    // Install `opencode` later with no core restart: reopening Settings › AI finds it at once.
    const binName = process.platform === "win32" ? "opencode.cmd" : "opencode";
    const binPath = join(commands, binName);
    await writeFile(binPath, "#!/bin/sh\nexit 0\n");
    await chmod(binPath, 0o755);

    const after = await core.listAgentClients();
    expect(after.find((c) => c.id === "opencode")?.noteConversationReady).toBe(true);
    expect(after.find((c) => c.id === "opencode")?.installed).toBe(true);
  });
});

describe("tick to use, nothing installed, and optional external setup", () => {
  // protects=ticking a program records consent and runs Note conversations with zero files written to temp HOME, unticking stops runs without touching files, and the optional external step keeps its own file writes, Undo, and Disconnect; fails_when=ticking writes settings or Skills, asks a second consent dialog, fails to stop after untick, or unticking wipes an external setup
  it("ticks to run with zero files written, unticks cleanly, and preserves optional external setup with Undo and Disconnect", async () => {
    const { core, home, note, run, consentAsked, waitForTurns } = await setupEnv();
    const claudeSettings = join(home, ".claude.json");
    const codexSettings = join(home, ".codex", "config.toml");
    const skillFile = join(home, ".agents", "skills", "incarnamind", "SKILL.md");

    // 1. Tick Claude Code: enables agents, records consent, creates internal pairing, writes NOTHING.
    const ticked = await core.setOwnAiProgram("claude-code", true);
    expect(ticked.enabled).toBe(true);
    expect(ticked.hostedEnabled).toEqual(["claude-code"]);
    expect(ticked.pairings).toHaveLength(1);
    expect(ticked.tickedOnly).toEqual([ticked.pairings[0]?.id]);
    expect(await readFile(claudeSettings, "utf8")).toBe(CLAUDE_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);

    // 2. Ask in a Note: runs immediately with ZERO extra consent dialog and ZERO files written.
    const started = await core.askInNote({ mindId: note.id, words: "How many riders?" });
    expect(started.kind).toBe("started");
    await waitForTurns(1);
    expect(consentAsked).toEqual([]);
    expect(run.runs).toHaveLength(1);
    expect(run.runs[0]?.client).toBe("claude-code");
    expect(await readFile(claudeSettings, "utf8")).toBe(CLAUDE_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);

    // 3. Untick Claude Code: revokes consent and removes internal-only pairing; next ask does not run.
    const unticked = await core.setOwnAiProgram("claude-code", false);
    expect(unticked.hostedEnabled).toEqual([]);
    expect(unticked.pairings).toEqual([]);
    expect(await core.askInNote({ mindId: note.id, words: "After untick" })).toEqual({
      kind: "link",
    });
    expect(run.runs).toHaveLength(1);
    expect(await readFile(claudeSettings, "utf8")).toBe(CLAUDE_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);

    // 4. Tick Codex: zero files written, runs Note conversation with zero extra consent dialog.
    const codexTicked = await core.setOwnAiProgram("codex", true);
    expect(codexTicked.hostedEnabled).toEqual(["codex"]);
    const codexPairingId = codexTicked.pairings[0]?.id ?? "";
    expect(codexTicked.tickedOnly).toEqual([codexPairingId]);
    expect(await readFile(codexSettings, "utf8")).toBe(CODEX_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);

    const codexRun = await core.askInNote({ mindId: note.id, words: "Codex check" });
    expect(codexRun.kind).toBe("started");
    await waitForTurns(2);
    expect(consentAsked).toEqual([]);
    expect(run.runs[1]?.client).toBe("codex");
    expect(await readFile(codexSettings, "utf8")).toBe(CODEX_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);

    // 5. Optional external step on Codex: writes config.toml and Skill; Undo reverts both while keeping the tick!
    const setUp = await core.setUpAgent({
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    expect(setUp.pairing.id).toBe(codexPairingId);
    expect(await readFile(codexSettings, "utf8")).toContain("[mcp_servers.incarnamind]");
    expect(await exists(skillFile)).toBe(true);
    const afterSetUp = await core.getAgents();
    expect(afterSetUp.tickedOnly).toEqual([]);
    expect(afterSetUp.hostedEnabled).toEqual(["codex"]);

    await core.undoAgentSetup(codexPairingId);
    expect(await readFile(codexSettings, "utf8")).toBe(CODEX_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);
    const afterUndo = await core.getAgents();
    expect(afterUndo.tickedOnly).toEqual([codexPairingId]);
    expect(afterUndo.hostedEnabled).toEqual(["codex"]);

    // 6. Set up externally again, then untick: untick revokes hosted consent ONLY, leaving external files intact.
    await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID], propose: true });
    expect(await readFile(codexSettings, "utf8")).toContain("[mcp_servers.incarnamind]");
    expect(await exists(skillFile)).toBe(true);

    const afterExternalUntick = await core.setOwnAiProgram("codex", false);
    expect(afterExternalUntick.hostedEnabled).toEqual([]);
    expect(afterExternalUntick.pairings.map((p) => p.id)).toEqual([codexPairingId]);
    expect(await readFile(codexSettings, "utf8")).toContain("[mcp_servers.incarnamind]");
    expect(await exists(skillFile)).toBe(true);
    expect(await core.askInNote({ mindId: note.id, words: "Blocked after untick" })).toEqual({
      kind: "link",
    });

    // 7. Optional step's own Disconnect removes config entry, Skill, and pairing as before.
    await core.disconnectAgent(codexPairingId);
    expect(await readFile(codexSettings, "utf8")).toBe(CODEX_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);
    expect((await core.getAgents()).pairings).toEqual([]);
  });
});
