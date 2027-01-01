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
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient, OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { HOSTED_CHECK_SENDS } from "../../src/core/agents";
import type { NoteTurnEvent } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { cliSearchFolders, normalizePathEntry } from "../../src/main/cliPresence";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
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
  const runs: {
    client: OwnAiClient;
    prompt: string;
    model?: string;
    listModels?: boolean;
    serverEnv: Record<string, string>;
  }[] = [];
  const purges: string[] = [];
  const installedByClient = new Map<OwnAiClient, boolean>();
  const freshByClient = new Map<OwnAiClient, boolean>();
  let onRun:
    | ((
        request: Parameters<OwnAiRunner["run"]>[0],
      ) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>)
    | null = null;
  let onInstalled: ((client: OwnAiClient) => Promise<boolean>) | null = null;
  let onStatus:
    | ((client: OwnAiClient) => Promise<Awaited<ReturnType<OwnAiRunner["status"]>>>)
    | null = null;
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async (client) =>
      onInstalled ? onInstalled(client) : (installedByClient.get(client) ?? true),
    preflightFresh: async (client) => freshByClient.get(client) ?? true,
    status: async (client) => {
      if (onStatus) return onStatus(client);
      if (!(installedByClient.get(client) ?? true)) return { kind: "missing" };
      freshByClient.set(client, true);
      return { kind: "ready" };
    },
    run: async (request) => {
      runs.push({
        client: request.client,
        prompt: request.prompt,
        ...(request.model !== undefined && { model: request.model }),
        ...(request.listModels !== undefined && { listModels: request.listModels }),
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
    setFresh: (client: OwnAiClient, fresh: boolean) => {
      freshByClient.set(client, fresh);
    },
    setOnRun: (fn: typeof onRun) => {
      onRun = fn;
    },
    setOnInstalled: (fn: typeof onInstalled) => {
      onInstalled = fn;
    },
    setOnStatus: (fn: typeof onStatus) => {
      onStatus = fn;
    },
  };
}

async function setupEnv(files = false) {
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
    ...(await ownAiWithFiles(run.adapter, files)),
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

  return {
    core,
    dataDir,
    home,
    commands,
    doc,
    folder,
    note,
    run,
    turns,
    consentAsked,
    waitForTurns,
  };
}

describe("a switched-on AI that cannot take a request by a link", () => {
  it.each([
    ["codex", { kind: "signed-out" }, "signed-out"],
    ["codex", { kind: "too-old", found: "0.100.0", lowest: "0.170.0" }, "too-old"],
    ["opencode", { kind: "unsupported" }, "update"],
    ["opencode", { kind: "settings-invalid" }, "settings-invalid"],
    ["opencode", { kind: "settings-unreadable" }, "settings-unreadable"],
    ["codex", { kind: "missing" }, "unreachable"],
    ["codex", { kind: "unknown" }, "no-answer"],
  ] as [OwnAiClient, OwnAiStatus, string][])(
    "says why %s cannot take the request when %s",
    async (client, status, problem) => {
      const { core, note, run } = await setupEnv();
      await core.setOwnAiProgram(client, true);
      run.setOnStatus(async () => status);
      expect(await core.listAgentsToAsk(note.id)).toEqual([]);
      const result = await core.askInNote({ mindId: note.id, words: "Summarize this." });
      expect(result).toMatchObject({
        kind: "problem",
        problem,
        ...(status.kind === "too-old" && {
          versions: { found: status.found, lowest: status.lowest },
        }),
      });
      if (result.kind !== "problem" || !result.conversationId)
        throw new Error("Missing unsent request");
      const turns = await core.noteConversation(result.conversationId);
      expect(turns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ request: "Summarize this.", outcome: "unsent", problem }),
        ]),
      );
    },
  );

  it.each([
    { kind: "signed-out" },
    { kind: "too-old", found: "0.100.0", lowest: "0.170.0" },
  ] as OwnAiStatus[])(
    "sends the same request after the program is ready: %s",
    async (firstStatus) => {
      const { core, note, run } = await setupEnv();
      await core.setOwnAiProgram("codex", true);
      let status: OwnAiStatus = firstStatus;
      run.setOnStatus(async () => status);
      const first = await core.askInNote({ mindId: note.id, words: "Summarize this." });
      expect(first.kind).toBe("problem");
      if (first.kind !== "problem" || !first.conversationId || !first.turnId)
        throw new Error("Missing unsent request");
      status = { kind: "ready" };
      const sent = await core.askInNote({
        mindId: note.id,
        words: "Summarize this.",
        conversationId: first.conversationId,
        replacingTurnId: first.turnId,
      });
      expect(sent.kind).toBe("started");
      await expect.poll(() => run.runs.length).toBe(1);
    },
  );

  it.each([{ kind: "signed-out" }, { kind: "unknown" }] as OwnAiStatus[])(
    "hands the request to an available connected app when %s",
    async (status) => {
      const { core, note, run } = await setupEnv();
      await core.setAgentsEnabled(true);
      await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID], propose: true });
      await core.setOwnAiProgram("codex", true);
      run.setOnStatus(async () => status);
      expect((await core.listAgentsToAsk(note.id)).length).toBeGreaterThan(0);
      expect(await core.askInNote({ mindId: note.id, words: "Summarize this." })).toEqual({
        kind: "link",
      });
    },
  );
});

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

    // 3. Untick Claude Code: revokes hosted consent while keeping its pairing id intact; next ask does not run.
    const claudePairingId = ticked.pairings[0]?.id ?? "";
    const unticked = await core.setOwnAiProgram("claude-code", false);
    expect(unticked.hostedEnabled).toEqual([]);
    expect(unticked.pairings.map((p) => p.id)).toEqual([claudePairingId]);
    expect(await core.askInNote({ mindId: note.id, words: "After untick" })).toEqual({
      kind: "link",
    });
    expect(run.runs).toHaveLength(1);
    expect(await readFile(claudeSettings, "utf8")).toBe(CLAUDE_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);

    // 4. Tick Codex: zero files written, runs Note conversation with zero extra consent dialog.
    const codexTicked = await core.setOwnAiProgram("codex", true);
    expect(codexTicked.hostedEnabled).toEqual(["codex"]);
    const codexPairingId = codexTicked.pairings.find((p) => p.client === "codex")?.id ?? "";
    expect(codexPairingId).not.toBe("");
    expect(codexTicked.tickedOnly).toContain(codexPairingId);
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
    expect(afterSetUp.tickedOnly).not.toContain(codexPairingId);
    expect(afterSetUp.hostedEnabled).toEqual(["codex"]);

    await core.undoAgentSetup(codexPairingId);
    expect(await readFile(codexSettings, "utf8")).toBe(CODEX_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);
    const afterUndo = await core.getAgents();
    expect(afterUndo.tickedOnly).toContain(codexPairingId);
    expect(afterUndo.hostedEnabled).toEqual(["codex"]);

    // 6. Set up externally again, then untick: untick revokes hosted consent ONLY, leaving external files intact.
    await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID], propose: true });
    expect(await readFile(codexSettings, "utf8")).toContain("[mcp_servers.incarnamind]");
    expect(await exists(skillFile)).toBe(true);

    const afterExternalUntick = await core.setOwnAiProgram("codex", false);
    expect(afterExternalUntick.hostedEnabled).toEqual([]);
    expect(afterExternalUntick.pairings.map((p) => p.id)).toContain(codexPairingId);
    expect(await readFile(codexSettings, "utf8")).toContain("[mcp_servers.incarnamind]");
    expect(await exists(skillFile)).toBe(true);
    expect(await core.askInNote({ mindId: note.id, words: "Blocked after untick" })).toEqual({
      kind: "link",
    });

    // 7. Optional step's own Disconnect removes config entry, Skill, and Codex pairing as before.
    await core.disconnectAgent(codexPairingId);
    expect(await readFile(codexSettings, "utf8")).toBe(CODEX_SETTINGS_BEFORE);
    expect(await exists(skillFile)).toBe(false);
    expect((await core.getAgents()).pairings.find((p) => p.id === codexPairingId)).toBeUndefined();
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
  it.each([true])(
    "stops current and queued turns on untick while keeping saved conversations, replies, Citations, and zero purge calls (#4088 #2, conversation files %s)",
    async (files) => {
      const { core, note, run, waitForTurns } = await setupEnv(files);
      await core.setOwnAiProgram("codex", true);
      await core.setUpAgent({ client: "codex", folderIds: [ALL_SHARED_ID], propose: true });

      // Turn 1 mints a real Citation on the old path or reads laid-out files on the files path.
      run.setOnRun(async (request) => {
        if (files) {
          const folder = filesFolderOf(request);
          expect(folder).toBeTruthy();
          return { kind: "finished", reply: "The ferry carried 212,000 riders." };
        }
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
      if (files) expect(savedBefore[0]?.citations).toEqual([]);
      else expect(savedBefore[0]?.citations.length).toBeGreaterThanOrEqual(1);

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
      if (files) expect(turn1After?.citations).toEqual([]);
      else expect(turn1After?.citations.length).toBeGreaterThanOrEqual(1);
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
    },
  );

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
    const { core, dataDir, note, consentAsked } = await setupEnv();
    await core.setAgentsEnabled(true);
    const { pairing } = await core.setUpAgent({
      client: "codex",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    // Simulate a pre-#4850 Codex connection whose stored hosted-agents consent covered Check only.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        "UPDATE data_flow_consents SET data_kinds = ? WHERE flow = 'hosted-agents' AND service_id = ?",
        [JSON.stringify(HOSTED_CHECK_SENDS), `agent:${pairing.id}`],
      );
    } finally {
      db.close();
    }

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
    const noteCandidates = await core.listNoteAgents(note.id);
    expect(noteCandidates.map((each) => each.client)).toEqual(["claude-code"]);
  });

  // protects=unticking a tick-only Codex preserves its pairing id, keeps saved conversations attributed to Codex and readable while unticked, and re-ticking reuses the same id so follow-ups resume cleanly; fails_when=untick deletes the pairing, conversations fall back to Claude Code, or follow-up returns link after re-tick
  it("keeps tick-only Codex pairing identity, history attribution, and follow-up continuity across untick and re-tick (#4088 re-review #1)", async () => {
    const { core, note, run, waitForTurns } = await setupEnv();
    const ticked = await core.setOwnAiProgram("codex", true);
    const codexId = ticked.pairings.find((p) => p.client === "codex")?.id ?? "";
    expect(codexId).not.toBe("");

    const first = await core.askInNote({ mindId: note.id, words: "First Codex turn" });
    expect(first.kind).toBe("started");
    if (first.kind !== "started") throw new Error("Expected started");
    await waitForTurns(1);

    const unticked = await core.setOwnAiProgram("codex", false);
    expect(unticked.hostedEnabled).toEqual([]);
    expect(unticked.pairings.find((p) => p.id === codexId)?.client).toBe("codex");
    const historyWhileUnticked = await core.noteConversations();
    expect(historyWhileUnticked).toHaveLength(1);
    expect(historyWhileUnticked[0]).toMatchObject({
      id: first.conversationId,
      pairingId: codexId,
      client: "codex",
    });
    expect(historyWhileUnticked[0]?.agent).not.toBe("Claude Code");
    const turnsWhileUnticked = await core.noteConversation(first.conversationId);
    expect(turnsWhileUnticked).toHaveLength(1);
    expect(turnsWhileUnticked[0]?.request).toBe("First Codex turn");

    const reticked = await core.setOwnAiProgram("codex", true);
    expect(reticked.pairings.filter((p) => p.client === "codex").map((p) => p.id)).toEqual([
      codexId,
    ]);
    const followUp = await core.askInNote({
      mindId: note.id,
      conversationId: first.conversationId,
      words: "Follow-up after re-tick",
    });
    expect(followUp.kind).toBe("started");
    await waitForTurns(2);
    expect(run.runs[1]?.client).toBe("codex");
  });

  // protects=when a program is replaced on disk, cached models drop immediately and a request still carrying an old model falls back to the program's current default without error, refreshing the model picker; fails_when=stale model throws an error or is passed to the new binary
  it("drops cached models when a binary changes and falls back to the current default when a stale model is sent", async () => {
    const { core, note, run, waitForTurns } = await setupEnv();
    let binaryVersion: "old" | "new" = "old";
    run.setOnRun(async (request) => {
      const modelId = binaryVersion === "old" ? "old-model" : "new-model";
      if (request.listModels) {
        request.progress?.({
          kind: "models",
          models: [
            {
              value: modelId,
              resolvedModel: modelId,
              displayName: binaryVersion === "old" ? "Old" : "New",
              description: "",
            },
          ],
        });
      }
      request.progress?.({ kind: "model", model: modelId });
      return { kind: "finished", reply: `Answered by ${binaryVersion}.` };
    });
    await core.setOwnAiProgram("claude-code", true);

    const first = await core.askInNote({ mindId: note.id, words: "Warm models" });
    expect(first.kind).toBe("started");
    await waitForTurns(1);
    expect((await core.noteModels(note.id)).models.map((m) => m.value)).toEqual(["old-model"]);

    binaryVersion = "new";
    run.setFresh("claude-code", false);
    expect((await core.noteModels(note.id)).models).toEqual([]);
    const staleAsk = await core.askInNote({
      mindId: note.id,
      words: "Stale model ask",
      model: "old-model",
    });
    expect(staleAsk.kind).toBe("started");
    await waitForTurns(2);
    expect(run.runs[1]?.model).toBeUndefined();
    expect(run.runs[1]?.listModels).toBe(true);
    const refreshed = await core.noteModels(note.id);
    expect(refreshed.models.map((m) => m.value)).toEqual(["new-model"]);
    expect(refreshed.ran).toBe("new-model");
  });

  // protects=removing a warmed program before asking with its stale model surfaces the missing-program problem instead of throwing a bad-request error; fails_when=model validation throws before checking installation
  it("reports missing instead of throwing when a stale model is sent after the program was removed", async () => {
    const { core, note, run, waitForTurns } = await setupEnv();
    run.setOnRun(async (request) => {
      if (request.listModels) {
        request.progress?.({
          kind: "models",
          models: [
            {
              value: "old-model",
              resolvedModel: "old-model",
              displayName: "Old",
              description: "",
            },
          ],
        });
      }
      request.progress?.({ kind: "model", model: "old-model" });
      return { kind: "finished", reply: "Warm reply." };
    });
    await core.setOwnAiProgram("claude-code", true);

    const first = await core.askInNote({ mindId: note.id, words: "Warm up" });
    expect(first.kind).toBe("started");
    await waitForTurns(1);
    expect((await core.noteModels(note.id)).models.map((m) => m.value)).toEqual(["old-model"]);

    run.setInstalled("claude-code", false);
    run.setFresh("claude-code", false);
    expect((await core.noteModels(note.id)).models).toEqual([]);

    const afterRemoval = await core.askInNote({
      mindId: note.id,
      words: "Ask after removal",
      model: "old-model",
    });
    expect(afterRemoval).toMatchObject({ kind: "problem", problem: "missing" });
  });

  // protects=when the default ticked program is removed while another ticked program remains installed, listNoteAgents, untargeted asks, and Note model/mode controls all skip the missing program and fall through to the installed one; fails_when=removed program stays first in listNoteAgents or blocks untargeted asks and controls
  it("skips a removed program across listNoteAgents, default asks, and model/mode controls", async () => {
    const { core, note, run, waitForTurns } = await setupEnv();
    run.setOnRun(async (request) => {
      if (request.listModels) {
        request.progress?.({
          kind: "models",
          models: [
            {
              value: `${request.client}-model`,
              resolvedModel: `${request.client}-model`,
              displayName: request.client,
              description: "",
            },
          ],
        });
      }
      request.progress?.({ kind: "model", model: `${request.client}-model` });
      return { kind: "finished", reply: `Reply from ${request.client}.` };
    });

    await core.setOwnAiProgram("claude-code", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await core.setOwnAiProgram("codex", true);

    const warmClaude = await core.askInNote({
      mindId: note.id,
      pairingId: (await core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id,
      words: "Warm Claude",
    });
    expect(warmClaude.kind).toBe("started");
    await waitForTurns(1);

    const warmCodex = await core.askInNote({ mindId: note.id, words: "Warm Codex" });
    expect(warmCodex.kind).toBe("started");
    await waitForTurns(2);
    expect(run.runs[1]?.client).toBe("codex");

    run.setInstalled("codex", false);
    run.setFresh("codex", false);

    expect(await core.ownAiRunsHere()).not.toContain("codex");
    expect((await core.listNoteAgents(note.id)).map((p) => p.client)).toEqual(["claude-code"]);

    await core.chooseNoteMode(note.id, null, "auto");
    const controls = await core.noteModels(note.id, null);
    expect(controls.models.map((m) => m.value)).toEqual(["claude-code-model"]);
    expect(controls.mode).toBe("auto");
    expect(controls.chosen).toBe(true);

    const untargeted = await core.askInNote({ mindId: note.id, words: "Ask after Codex removed" });
    expect(untargeted.kind).toBe("started");
    await waitForTurns(3);
    expect(run.runs[2]?.client).toBe("claude-code");
  });

  // protects=hosted-only (ticked-only) pairings appear in the Note candidate list (listNoteAgents) and NEVER in the outside handoff list (listAgentsToAsk) or Document Ask, matching askAgent's refusal; fails_when=Document Ask offers a ticked-only Kimi pairing or listNoteAgents omits it
  it("keeps hosted-only pairings out of outside-agent and Document Ask lists while offering them for Notes (#4088 re-review #4)", async () => {
    const { core, doc, note, run, waitForTurns } = await setupEnv();
    const ticked = await core.setOwnAiProgram("kimi-code", true);
    const kimiId = ticked.pairings.find((p) => p.client === "kimi-code")?.id ?? "";
    expect(kimiId).not.toBe("");

    expect(await core.listAgentsToAsk(note.id)).toEqual([]);
    expect(await core.listAgentsToAsk(null, doc.id)).toEqual([]);
    await expect(
      core.askAgent({
        pairingId: kimiId,
        mindId: note.id,
        ask: { kind: "question", text: "Outside handoff" },
      }),
    ).rejects.toThrow();

    expect((await core.listNoteAgents(note.id)).map((p) => p.id)).toEqual([kimiId]);
    const asked = await core.askInNote({ mindId: note.id, words: "Ask Kimi in Note" });
    expect(asked.kind).toBe("started");
    await waitForTurns(1);
    expect(run.runs[0]?.client).toBe("kimi-code");
  });

  // protects=pressing Stop while an untargeted Note request is still discovering which program is installed cancels before the runner starts and ends as a stopped turn; fails_when=Stop is ignored during discovery and the runner launches and lands a reply
  it("cancels an untargeted request stopped during program discovery with no runner call", async () => {
    const { core, note, run, turns, waitForTurns } = await setupEnv();
    await core.setOwnAiProgram("claude-code", true);
    const gate = Promise.withResolvers<boolean>();
    const entered = Promise.withResolvers<void>();
    run.setOnInstalled(async () => {
      entered.resolve();
      return gate.promise;
    });

    const pendingAsk = core.askInNote({ mindId: note.id, words: "Stop during discovery" });
    await entered.promise;
    await core.stopInNote(note.id);
    gate.resolve(true);

    const started = await pendingAsk;
    expect(started.kind).toBe("started");
    await waitForTurns(1);
    expect(turns.at(-1)?.state).toBe("stopped");
    expect(run.runs).toHaveLength(0);
  });

  // protects=once a request is registered for cancellation, Stop wins over a pending status check resolving signed-out so the turn ends stopped rather than returning a problem; fails_when=signed-out status overrides Stop and returns a problem
  it("ends as a stopped turn when Stop arrives while the status check is pending and later resolves signed-out", async () => {
    const { core, note, run, turns, waitForTurns } = await setupEnv();
    await core.setOwnAiProgram("claude-code", true);
    const gate = Promise.withResolvers<Awaited<ReturnType<OwnAiRunner["status"]>>>();
    const entered = Promise.withResolvers<void>();
    run.setOnStatus(async () => {
      entered.resolve();
      return gate.promise;
    });

    const pendingAsk = core.askInNote({ mindId: note.id, words: "Stop during status" });
    await entered.promise;
    await core.stopInNote(note.id);
    gate.resolve({ kind: "signed-out" });

    const started = await pendingAsk;
    expect(started.kind).toBe("started");
    await waitForTurns(1);
    expect(turns.at(-1)?.state).toBe("stopped");
    expect(run.runs).toHaveLength(0);
  });

  // protects=once a request is registered for cancellation, Stop wins over a socket wait that rejects so the turn ends stopped with no link handoff; fails_when=a rejected socket wait returns link after Stop
  it("ends as a stopped turn with no link handoff when Stop arrives during a socket wait that rejects", async () => {
    const { createOwnAiConversations } = await import("../../src/core/agents/ownAiConversations");
    const { migrate, migrations, openDatabase } = await import("../../src/core/storage");
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, "incarnamind.sqlite"));
    migrate(db, migrations);
    const lifetime = new AbortController();
    const run = fakeRunner();
    const log = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
    const pairing = {
      id: "p-claude",
      name: "Claude Code",
      folderIds: [ALL_SHARED_ID],
      client: "claude-code",
      propose: true,
      createdAt: "2026-12-05T00:00:00.000Z",
      lastUsedAt: null,
    };
    const enteredSocket = Promise.withResolvers<void>();
    const socketGate = Promise.withResolvers<void>();
    const events: NoteTurnEvent[] = [];
    let seq = 0;
    const convs = createOwnAiConversations({
      db,
      log,
      now: () => "2026-12-05T00:00:00.000Z",
      newId: () => `id-${++seq}`,
      lifetime: lifetime.signal,
      runner: run.adapter,
      askable: () => [pairing],
      isHostedEnabled: () => true,
      isTickedOnly: () => true,
      titleOf: () => "Harbour note",
      noteStatus: () => (_id, fallback) => ({ title: fallback, deleted: false }),
      agentName: () => "Claude Code",
      conversationGrant: () => ({
        launch: { command: "node", args: [], env: {} },
        end: async () => undefined,
      }),
      ensureReachable: async () => {
        enteredSocket.resolve();
        await socketGate.promise;
      },
      consented: async () => true,
      heldBack: () => null,
      onReachChange: () => () => undefined,
      turned: (event) => {
        if (event.state !== "working") events.push(event);
      },
      moded: () => undefined,
    });
    try {
      const pendingAsk = convs.ask({ mindId: "mind-1", words: "Stop during socket wait" });
      await enteredSocket.promise;
      convs.stop("mind-1");
      socketGate.reject(new Error("socket unavailable"));

      const started = await pendingAsk;
      expect(started.kind).toBe("started");
      const deadline = Date.now() + 2_000;
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(events.at(-1)?.state).toBe("stopped");
      expect(run.runs).toHaveLength(0);
    } finally {
      lifetime.abort();
      db.close();
    }
  });

  // protects=a stopped start from Note A settling after Note B started a live turn in the same conversation never overwrites or deletes Note B's running entry so Stop on Note B still aborts its runner; fails_when=Note A's stopped turn deletes Note B's running entry and leaves B unabortable
  it("never overwrites or deletes a live turn on the same conversation when an earlier stopped start settles", async () => {
    const { createOwnAiConversations } = await import("../../src/core/agents/ownAiConversations");
    const { migrate, migrations, openDatabase } = await import("../../src/core/storage");
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, "incarnamind.sqlite"));
    migrate(db, migrations);
    const lifetime = new AbortController();
    const run = fakeRunner();
    const log = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
    const pairing = {
      id: "p-claude",
      name: "Claude Code",
      folderIds: [ALL_SHARED_ID],
      client: "claude-code",
      propose: true,
      createdAt: "2026-12-05T00:00:00.000Z",
      lastUsedAt: null,
    };
    let socketCalls = 0;
    const enteredSocketA = Promise.withResolvers<void>();
    const socketGateA = Promise.withResolvers<void>();
    const enteredRunnerB = Promise.withResolvers<void>();
    let runnerBSignal: AbortSignal | null = null;
    const events: NoteTurnEvent[] = [];
    let seq = 0;
    const convs = createOwnAiConversations({
      db,
      log,
      now: () => "2026-12-05T00:00:00.000Z",
      newId: () => `id-${++seq}`,
      lifetime: lifetime.signal,
      runner: run.adapter,
      askable: () => [pairing],
      isHostedEnabled: () => true,
      isTickedOnly: () => true,
      titleOf: (id) => `Note ${id}`,
      noteStatus: () => (_id, fallback) => ({ title: fallback, deleted: false }),
      agentName: () => "Claude Code",
      conversationGrant: () => ({
        launch: { command: "node", args: [], env: {} },
        end: async () => undefined,
      }),
      ensureReachable: async () => {
        socketCalls += 1;
        if (socketCalls === 2) {
          enteredSocketA.resolve();
          await socketGateA.promise;
        }
      },
      consented: async () => true,
      heldBack: () => null,
      onReachChange: () => () => undefined,
      turned: (event) => {
        if (event.state !== "working") events.push(event);
      },
      moded: () => undefined,
    });
    try {
      const seed = await convs.ask({ mindId: "note-a", words: "Seed conversation" });
      expect(seed.kind).toBe("started");
      if (seed.kind !== "started") throw new Error("Expected started");
      const convId = seed.conversationId;
      await expect.poll(() => events.length).toBeGreaterThanOrEqual(1);

      run.setOnRun(async (request) => {
        runnerBSignal = request.signal;
        enteredRunnerB.resolve();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "failed", reason: "other" };
      });

      const askA = convs.ask({ mindId: "note-a", conversationId: convId, words: "Ask A" });
      await enteredSocketA.promise;
      convs.stop(convId);

      const askB = await convs.ask({ mindId: "note-b", conversationId: convId, words: "Ask B" });
      expect(askB.kind).toBe("started");
      await enteredRunnerB.promise;

      socketGateA.reject(new Error("socket failed for A"));
      const settledA = await askA;
      expect(settledA.kind).toBe("started");
      await new Promise((resolve) => setTimeout(resolve, 30));

      convs.stop(convId);
      expect((runnerBSignal as AbortSignal | null)?.aborted).toBe(true);
    } finally {
      lifetime.abort();
      db.close();
    }
  });

  // protects=when Stop arrives during socket wait and consent is revoked before the wait rejects, Stop wins and the turn records stopped rather than failed/taken-back; fails_when=revoking consent after Stop overrides the stopped turn with failed/taken-back
  it("records stopped rather than failed/taken-back when consent is revoked after Stop during socket wait", async () => {
    const { createOwnAiConversations } = await import("../../src/core/agents/ownAiConversations");
    const { migrate, migrations, openDatabase } = await import("../../src/core/storage");
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, "incarnamind.sqlite"));
    migrate(db, migrations);
    const lifetime = new AbortController();
    const run = fakeRunner();
    const log = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
    const pairing = {
      id: "p-claude",
      name: "Claude Code",
      folderIds: [ALL_SHARED_ID],
      client: "claude-code",
      propose: true,
      createdAt: "2026-12-05T00:00:00.000Z",
      lastUsedAt: null,
    };
    let revoked = false;
    const enteredSocket = Promise.withResolvers<void>();
    const socketGate = Promise.withResolvers<void>();
    const events: NoteTurnEvent[] = [];
    let seq = 0;
    const convs = createOwnAiConversations({
      db,
      log,
      now: () => "2026-12-05T00:00:00.000Z",
      newId: () => `id-${++seq}`,
      lifetime: lifetime.signal,
      runner: run.adapter,
      askable: () => [pairing],
      isHostedEnabled: () => true,
      isTickedOnly: () => true,
      titleOf: () => "Harbour note",
      noteStatus: () => (_id, fallback) => ({ title: fallback, deleted: false }),
      agentName: () => "Claude Code",
      conversationGrant: () => ({
        launch: { command: "node", args: [], env: {} },
        end: async () => undefined,
      }),
      ensureReachable: async () => {
        enteredSocket.resolve();
        await socketGate.promise;
      },
      consented: async () => true,
      heldBack: () => (revoked ? "taken-back" : null),
      onReachChange: () => () => undefined,
      turned: (event) => {
        if (event.state !== "working") events.push(event);
      },
      moded: () => undefined,
    });
    try {
      const pendingAsk = convs.ask({ mindId: "mind-1", words: "Stop then revoke" });
      await enteredSocket.promise;
      convs.stop("mind-1");
      revoked = true;
      socketGate.reject(new Error("socket unavailable"));

      const started = await pendingAsk;
      expect(started.kind).toBe("started");
      await expect.poll(() => events.length).toBeGreaterThanOrEqual(1);
      expect(events.at(-1)?.state).toBe("stopped");
      expect(events.at(-1)?.problem).toBeNull();
      expect(run.runs).toHaveLength(0);
    } finally {
      lifetime.abort();
      db.close();
    }
  });

  // protects=when listener startup fails on first enable, rollback removes the pairing and hosted consent and clears the obsolete listenProblem so a second enable succeeds once the socket is fixed; fails_when=the second enable throws the stale socket error in ensureReachable before retrying listener startup
  it("retries listener startup on a second enable after first enable fails at listener startup", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const shim = await buildAgentShim();
    const run = fakeRunner();
    const baseAgents = await agentsAdapter(dataDir);
    const socketPath = baseAgents?.socketPath;
    if (!baseAgents || !socketPath) throw new Error("Expected agents adapter with socketPath.");

    // Occupy the socket path so listener startup fails on the first enable.
    const blocker = createServer();
    await new Promise<void>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(socketPath, () => resolve());
    });

    const core = startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: run.adapter,
      agents: {
        ...baseAgents,
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });
    try {
      await expect(core.setOwnAiProgram("codex", true)).rejects.toThrow();

      // Rollback removed the newly created pairing and its hosted consent.
      expect((await core.getAgents()).pairings).toHaveLength(0);
      expect((await core.getAgents()).hostedEnabled).toEqual([]);
      const flowsAfterFail = await core.listDataFlows();
      expect(
        flowsAfterFail.some((f) => f.flow.id === "hosted-agents" && f.consent === "accepted"),
      ).toBe(false);

      // Free the socket and retry enabling Codex.
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      await rm(socketPath, { force: true }).catch(() => undefined);

      const retried = await core.setOwnAiProgram("codex", true);
      expect(retried.pairings).toHaveLength(1);
      expect(retried.pairings[0]?.client).toBe("codex");
      expect(retried.hostedEnabled).toEqual(["codex"]);
      const flowsAfterRetry = await core.listDataFlows();
      expect(
        flowsAfterRetry.some((f) => f.flow.id === "hosted-agents" && f.consent === "accepted"),
      ).toBe(true);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve())).catch(() => undefined);
      core.close();
    }
  });
});
