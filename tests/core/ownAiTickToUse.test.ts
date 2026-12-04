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
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { cliSearchFolders, normalizePathEntry } from "../../src/main/cliPresence";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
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
  const purges: string[] = [];
  const installedByClient = new Map<OwnAiClient, boolean>();
  const freshByClient = new Map<OwnAiClient, boolean>();
  let onRun:
    | ((
        request: Parameters<OwnAiRunner["run"]>[0],
      ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>)
    | null = null;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async (client) => installedByClient.get(client) ?? true,
    preflightFresh: async (client) => freshByClient.get(client) ?? true,
    status: async (client) =>
      (installedByClient.get(client) ?? true) ? { kind: "ready" } : { kind: "missing" },
    run: async (request) => {
      runs.push({
        client: request.client,
        prompt: request.prompt,
        serverEnv: { ...request.server.env },
      });
      if (onRun) return onRun(request);
      return { kind: "finished", reply: `Answered by ${request.client}.` };
    },
    purge: async (key) => {
      purges.push(key);
      return true;
    },
  };
  return {
    adapter,
    runs,
    purges,
    setInstalled: (client: OwnAiClient, installed: boolean) => {
      installedByClient.set(client, installed);
      freshByClient.set(client, installed);
    },
    setOnRun: (fn: typeof onRun) => {
      onRun = fn;
    },
  };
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

    // 1. Tick Claude Code: keeps ordinary outside-agent access off, records hosted consent, creates
    // internal pairing, writes NOTHING.
    const ticked = await core.setOwnAiProgram("claude-code", true);
    expect(ticked.enabled).toBe(false);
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

  // protects=ticking a program grants hosted Note use only and never reauthorizes a revoked external agents consent; external tokens remain refused while Note asks succeed; fails_when=setOwnAiProgram flips revoked agents consent back to accepted, admits a revoked external token, or fails to run Notes
  it("never reauthorizes a revoked outside-access consent when turning Note use on (#4088 #1)", async () => {
    const { core, note, run, waitForTurns } = await setupEnv();
    await core.setAgentsEnabled(true);
    const setUp = await core.setUpAgent({
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const serviceId = `agent:${setUp.pairing.id}`;
    await core.revokeConsent("agents", serviceId);

    const beforeFlows = await core.listDataFlows();
    expect(
      beforeFlows.find((f) => f.flow.id === "agents" && f.flow.service.id === serviceId)?.consent,
    ).toBe("not-asked");

    // Turn on "Use Codex in IncarnaMind": grants hosted-agents ONLY; agents stays revoked!
    const enabled = await core.setOwnAiProgram("codex", true);
    expect(enabled.hostedEnabled).toEqual(["codex"]);
    const afterFlows = await core.listDataFlows();
    expect(
      afterFlows.find((f) => f.flow.id === "agents" && f.flow.service.id === serviceId)?.consent,
    ).toBe("not-asked");
    expect(
      afterFlows.find((f) => f.flow.id === "hosted-agents" && f.flow.service.id === serviceId)
        ?.consent,
    ).toBe("accepted");

    // External token stays refused when called outside IncarnaMind.
    const externalLaunch = await core.getAgentLaunch(setUp.pairing.id);
    const externalClient = await connectLegacyAgent(externalLaunch);
    const refused = await externalClient.callTool({ name: "list_minds", arguments: {} });
    expect(refused.isError).toBe(true);

    // Note ask works through hosted-agents consent (using the per-run grant).
    run.setOnRun(async (request) => {
      const client = await connectLegacyAgent(request.server);
      const listed = await client.callTool({ name: "list_minds", arguments: {} });
      expect(listed.isError).not.toBe(true);
      return { kind: "finished", reply: "Answered by codex." };
    });
    const started = await core.askInNote({
      mindId: note.id,
      words: "Read harbour numbers",
      pairingId: setUp.pairing.id,
    });
    expect(started.kind).toBe("started");
    await waitForTurns(1);
    expect(run.runs).toHaveLength(1);
    expect(run.runs[0]?.client).toBe("codex");

    // When ordinary outside-agent access is turned off, ticking Claude Code on must keep
    // `agents.enabled` false and keep an accepted external pairing's MCP calls refused.
    await core.allowDataFlow("agents", serviceId);
    await core.setAgentsEnabled(false);
    const withAgentsOff = await core.setOwnAiProgram("claude-code", true);
    expect(withAgentsOff.enabled).toBe(false);
    const stillRefused = await externalClient.callTool({ name: "list_minds", arguments: {} });
    expect(stillRefused.isError).toBe(true);
    const claudeTurn = await core.askInNote({
      mindId: note.id,
      words: "Ask Claude with agents off",
    });
    expect(claudeTurn.kind).toBe("started");
    await waitForTurns(2);
    expect(run.runs[1]?.client).toBe("claude-code");
  });

  // protects=turning a program off stops active and queued turns and preserves every saved conversation, reply and Citation with zero purge calls; fails_when=unticking deletes saved conversations, drops Citations, or calls runner.purge
  it("stops current and queued turns on untick while keeping saved conversations, replies, Citations, and zero purge calls (#4088 #2)", async () => {
    const { core, note, run, waitForTurns } = await setupEnv();
    await core.setOwnAiProgram("codex", true);
    await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID], propose: true });

    // Turn 1 mints a real Citation via MCP search + cite and saves conversation + reply + Citation.
    run.setOnRun(async (request) => {
      const client = await connectLegacyAgent(request.server);
      const found = await client.callTool({
        name: "search",
        arguments: { query: "ferry carried 212,000 riders" },
      });
      const passages = (found.structuredContent as { passages?: { passageId: string }[] })
        ?.passages;
      const passageId = passages?.[0]?.passageId ?? "";
      expect(passageId).not.toBe("");
      const cited = await client.callTool({
        name: "cite",
        arguments: {
          citations: [{ passageId, quote: "The ferry carried 212,000 riders." }],
        },
      });
      const citations = (cited.structuredContent as { citations?: { cite: string | null }[] })
        ?.citations;
      const token = citations?.find((each) => each.cite !== null)?.cite ?? "";
      expect(token).not.toBe("");
      return { kind: "finished", reply: `The ferry carried 212,000 riders.${token}` };
    });

    const first = await core.askInNote({ mindId: note.id, words: "First saved question" });
    expect(first.kind).toBe("started");
    await waitForTurns(1);
    const savedBefore = await core.noteTurnsForMind(note.id);
    expect(savedBefore).toHaveLength(1);
    expect(savedBefore[0]?.request).toBe("First saved question");
    expect(savedBefore[0]?.reply).toContain("212,000 riders");
    expect(savedBefore[0]?.citations.length).toBeGreaterThanOrEqual(1);

    // Turn 2 blocks in-flight; queue Turn 3 while Turn 2 is active, then untick Codex.
    let startedSecond!: () => void;
    const secondRunning = new Promise<void>((resolve) => {
      startedSecond = resolve;
    });
    run.setOnRun(async (request) => {
      startedSecond();
      await new Promise<void>((resolve) => {
        if (request.signal.aborted) resolve();
        else request.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return { kind: "failed", reason: "other" };
    });

    const second = await core.askInNote({ mindId: note.id, words: "In-flight turn" });
    expect(second.kind).toBe("started");
    await secondRunning;
    const queued = await core.askInNote({ mindId: note.id, words: "Queued follow-up" });
    expect(queued.kind).toBe("sent");

    await core.setOwnAiProgram("codex", false);
    await waitForTurns(2);

    // Zero purge calls, queued follow-up never ran and transitioned to unsent (not stuck waiting),
    // and saved Turn 1 text + reply + Citation remain intact!
    expect(run.purges).toEqual([]);
    expect(run.runs).toHaveLength(2);
    const savedAfter = await core.noteTurnsForMind(note.id);
    const turn1After = savedAfter.find((t) => t.request === "First saved question");
    expect(turn1After?.reply).toContain("212,000 riders");
    expect(turn1After?.citations.length).toBeGreaterThanOrEqual(1);
    const queuedAfter = savedAfter.find((t) => t.request === "Queued follow-up");
    expect(queuedAfter?.outcome).toBe("unsent");

    // Same guarantee for a ticked-only program (Claude Code): untick keeps saved conversation, Citation, and calls zero purge!
    run.setOnRun(null);
    await core.setOwnAiProgram("claude-code", true);
    const claudeAsk = await core.askInNote({
      mindId: note.id,
      words: "Ticked-only saved question",
    });
    expect(claudeAsk.kind).toBe("started");
    await waitForTurns(3);
    await core.setOwnAiProgram("claude-code", false);
    expect(run.purges).toEqual([]);
    const afterClaudeUntick = await core.noteTurnsForMind(note.id);
    expect(
      afterClaudeUntick.some(
        (t) => t.request === "Ticked-only saved question" && t.reply.includes("claude-code"),
      ),
    ).toBe(true);
  });

  // protects=removing a warm program's executable surfaces the plain missing problem on the very ask that hits it instead of running a stale cached path or returning generic failure; fails_when=a removed warm program runs stale or fails with generic other
  it("reports missing on the affected Note ask when a warm program is removed (#4088 #3)", async () => {
    const { core, note, run, waitForTurns } = await setupEnv();
    await core.setOwnAiProgram("claude-code", true);

    const first = await core.askInNote({ mindId: note.id, words: "Warm turn" });
    expect(first.kind).toBe("started");
    await waitForTurns(1);
    expect(run.runs).toHaveLength(1);

    // Program is uninstalled before the next ask.
    run.setInstalled("claude-code", false);
    const second = await core.askInNote({ mindId: note.id, words: "Ask after removal" });
    expect(second).toMatchObject({ kind: "problem", problem: "missing" });
    expect(run.runs).toHaveLength(1);
  });

  // protects=a legacy check-only Codex setup reports checksOnly with switch Off so Note use still asks for consent on first request; fails_when=legacy Codex appears ticked on or lacks checksOnly
  it("reports legacy check-only Codex as switch Off with checksOnly and still asks consent on first Note ask (#4088 #5)", async () => {
    const { core, note, consentAsked } = await setupEnv();
    await core.setAgentsEnabled(true);
    await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID], propose: true });

    const state = await core.getAgents();
    expect(state.hostedEnabled).not.toContain("codex");
    expect(state.checksOnly).toContain("codex");

    // First Note ask triggers the legacy hosted-agents consent prompt as today.
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, false);
    });
    const asked = await core.askInNote({ mindId: note.id, words: "Legacy Note ask" });
    expect(asked).toEqual({ kind: "link" });
    expect(consentAsked).toContain("hosted-agents");
  });

  // protects=an untargeted Note ask and its model/mode controls select only from programs switched on and never get blocked by a newer unticked external pairing; fails_when=an unticked external Codex pairing blocks an enabled Claude Code or mismatches controls
  it("picks from switched-on programs when no program is named (#4088 #6)", async () => {
    const { core, note, run, waitForTurns } = await setupEnv();
    run.setOnRun(async (request) => {
      if (request.client === "claude-code") {
        request.progress?.({
          kind: "models",
          models: [
            {
              value: "sonnet",
              resolvedModel: "sonnet",
              displayName: "Sonnet",
              description: "Fast",
            },
          ],
        });
      }
      return { kind: "finished", reply: `Answered by ${request.client}.` };
    });
    await core.setOwnAiProgram("claude-code", true);
    await core.setOwnAiProgram("codex", true);
    await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID], propose: true });
    await core.setOwnAiProgram("codex", false);

    // Claude Code is still On, Codex is Off (with a newer external pairing): untargeted ask and
    // its model/mode controls all select Claude Code!
    const started = await core.askInNote({ mindId: note.id, words: "Pick switched-on program" });
    expect(started.kind).toBe("started");
    await waitForTurns(1);
    expect(run.runs).toHaveLength(1);
    expect(run.runs[0]?.client).toBe("claude-code");

    await core.chooseNoteMode(note.id, null, "auto");
    const controls = await core.noteModels(note.id, null);
    expect(controls.models.map((each) => each.value)).toEqual(["sonnet"]);
    expect(controls.mode).toBe("auto");
    expect(controls.chosen).toBe(true);
  });
});
