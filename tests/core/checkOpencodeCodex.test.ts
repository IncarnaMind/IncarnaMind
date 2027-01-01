/**
 * Public-interface Check tests for OpenCode and Codex using recorded event streams from each
 * program (no network, no real API keys): Note Check (`core.checkWithOwnAi`) and Reply Check
 * (`core.checkReplyWithOwnAi`) land marks on OpenCode >= 2.4.2 and on Codex with a custom model
 * provider + pre-turn error notice + benign events, and report plain-word problems (never stuck on
 * "Asked OpenCode" or misleading "Connect it in Settings") when a Check cannot finish.
 */
import { spawn as spawnNode } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent, OwnAiCheckEnd, ReplyCheckEnd } from "../../src/core/api";
import * as agentCommand from "../../src/main/agentCommand";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { createOwnAi } from "../../src/main/ownAi";
import { ownCheckProblemKey } from "../../src/renderer/src/components/agents/agentWords";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }) as Record<string, string>);
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

const FAKE_OPENCODE = join(__dirname, "../../e2e/fixtures/fakeOpenCode.mjs");
const FAKE_CODEX = join(__dirname, "../../e2e/fixtures/fakeCodex.mjs");

const FERRY = "The ferry carried 212,000 passengers in 2025.";
const CLAIM = "The ferry carried 212,000 passengers in 2025.";

let bin: string;
let ocModeFile: string;
let codexModeFile: string;
let capturedSpawns: {
  command: string;
  args: string[];
  env: Record<string, string>;
  configToml: string | null;
  configTomlMode: number | null;
}[];

beforeAll(async () => {
  await buildAgentShim();
});

beforeEach(async () => {
  bin = await realpath(await mkdtemp(join(tmpdir(), "check-oc-codex-")));
  ocModeFile = join(bin, "oc-mode");
  codexModeFile = join(bin, "codex-mode");
  capturedSpawns = [];
  for (const name of ["opencode", "codex"]) {
    await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, name), 0o755);
    if (process.platform === "win32") await writeFile(join(bin, `${name}.cmd`), "@exit /b 0\r\n");
  }
  shell.PATH = bin;
  shell.HOME = join(bin, "home");
  delete shell.DEEPSEEK_API_KEY;
  delete shell.CORP_API_KEY;
  delete shell.OPENAI_API_KEY;
  delete shell.OPENCODE_CONFIG_CONTENT;
  delete shell.OPENCODE_CONFIG;
  delete shell.OPENCODE_CONFIG_DIR;

  launch.mockImplementation(
    async (
      command: string,
      args: string[],
      options: { cwd?: string; env?: Record<string, string> },
    ) => {
      const cfgPath = options.env?.CODEX_HOME ? join(options.env.CODEX_HOME, "config.toml") : null;
      const hasCfg = cfgPath !== null && existsSync(cfgPath);
      capturedSpawns.push({
        command,
        args: [...args],
        env: { ...(options.env ?? {}) },
        configToml: hasCfg ? await readFile(cfgPath, "utf8") : null,
        configTomlMode: hasCfg ? (await stat(cfgPath)).mode & 0o777 : null,
      });
      const isCodex = command.endsWith("codex") || command.endsWith("codex.cmd");
      const fixture = isCodex ? FAKE_CODEX : FAKE_OPENCODE;
      const modePath = isCodex ? codexModeFile : ocModeFile;
      const child = spawnNode(process.execPath, [fixture, ...args], {
        cwd: options.cwd,
        env: {
          ...process.env,
          HOME: shell.HOME,
          ...(shell.OPENCODE_CONFIG !== undefined && { OPENCODE_CONFIG: shell.OPENCODE_CONFIG }),
          ...(shell.OPENCODE_CONFIG_DIR !== undefined && {
            OPENCODE_CONFIG_DIR: shell.OPENCODE_CONFIG_DIR,
          }),
          ...(shell.OPENCODE_CONFIG_CONTENT !== undefined && {
            OPENCODE_CONFIG_CONTENT: shell.OPENCODE_CONFIG_CONTENT,
          }),
          ...options.env,
          INCARNAMIND_TEST_OWN_AI_MODE_FILE: modePath,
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
  await rm(bin, { recursive: true, force: true });
});

async function setupCore(client: "opencode" | "codex", both = false) {
  const conversations = join(bin, "conversations");
  const realOwnAi = createOwnAi({
    command: null,
    codexCommand: client === "codex" || both ? "codex" : null,
    opencodeCommand: client === "opencode" || both ? "opencode" : null,
    conversations,
  });
  const ownAi: OwnAiRunner = {
    ...realOwnAi,
    async run(request) {
      if (!request.conversation) return realOwnAi.run(request);
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        const searched = (await agent.callTool({
          name: "search",
          arguments: { query: "ferry passengers", cited: true },
        })) as { structuredContent?: { passages?: { passageId: string }[] } };
        const passageId = searched.structuredContent?.passages?.[0]?.passageId ?? "";
        const cited = (await agent.callTool({
          name: "cite",
          arguments: { citations: [{ passageId, quote: FERRY }] },
        })) as { structuredContent?: { citations?: { cite: string | null }[] } };
        const handle = cited.structuredContent?.citations?.[0]?.cite ?? "";
        return { kind: "finished", reply: `${FERRY} ${handle}` };
      } finally {
        await agent.close();
      }
    },
  };
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const started = await startAgentsCore(
    checkingModel({}, []),
    { canvasFiles, ownAi },
    { modelSetUp: false },
  );
  const { core } = started;
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour Report.md", `# Harbour Report\n\n${FERRY}\n`),
  ]);
  if (!doc) throw new Error("Document wasn't added.");
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const connected = await core.connectAgent({
    name: client === "opencode" ? "OpenCode" : "Codex",
    client,
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Harbour Note", folderId: folder.id });
  const mindClient = await connectToMind(core, mind.id);
  writeMind(mindClient, [note(CLAIM)]);
  await mindClient.settled();
  const noteEnds: OwnAiCheckEnd[] = [];
  const replyEnds: ReplyCheckEnd[] = [];
  const turns: NoteTurnEvent[] = [];
  core.on("agents.ownCheck", (end) => noteEnds.push(end));
  core.on("agents.replyCheck", (end) => replyEnds.push(end));
  core.on("agents.noteTurn", (event) => turns.push(event));
  return {
    ...started,
    folder,
    doc,
    pairing: connected.pairing,
    mindId: mind.id,
    mindClient,
    noteEnds,
    replyEnds,
    turns,
  };
}

describe("public-interface Check on OpenCode and Codex", () => {
  it("checks with OpenCode when Codex hangs before starting", async () => {
    await writeFile(codexModeFile, "slow-preflight");
    await writeFile(ocModeFile, "check-ok");
    const originalShort = agentCommand.short;
    const shortened = vi
      .spyOn(agentCommand, "short")
      .mockImplementation((path, args, options) =>
        originalShort(
          path,
          args,
          args[1] === "prompt-input" ? { ...options, timeoutMs: 500 } : options,
        ),
      );
    const ctx = await setupCore("opencode", true);
    try {
      await ctx.core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [ctx.folder.id],
        propose: false,
      });
      await ctx.core.setOwnAiProgram("opencode", true);
      await ctx.core.setOwnAiProgram("codex", true);
      expect(await ctx.core.checkWithOwnAi(ctx.mindId)).toMatchObject({
        kind: "started",
        pairing: { id: ctx.pairing.id },
      });
      await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 30_000 });
      expect(ctx.noteEnds[0]).toMatchObject({ outcome: "landed", pairingId: ctx.pairing.id });
      const codex = capturedSpawns.filter(
        (each) => each.command.endsWith("codex") || each.command.endsWith("codex.cmd"),
      );
      expect(codex.filter((each) => each.args[1] === "prompt-input")).toHaveLength(1);
      expect(codex.some((each) => each.args[0] === "exec")).toBe(false);
    } finally {
      shortened.mockRestore();
      await ctx.core.close();
    }
  }, 60_000);
  it.each([
    [
      "en",
      "settings-unreadable",
      "The settings of Codex couldn’t be read, so the check didn’t start. Try again.",
    ],
    ["zh-CN", "settings-unreadable", "无法读取 Codex 的设置，核对没有开始。再试一次。"],
    [
      "en",
      "settings-invalid",
      "Codex can’t start with its current settings. Fix them in Codex, then try again.",
    ],
    ["zh-CN", "settings-invalid", "Codex 无法用当前的设置启动。在 Codex 中修正后再试一次。"],
  ] as const)(
    "uses the same settings words for a Note, file and Canvas (%s)",
    (language, problem, words) => {
      for (const item of [false, true]) {
        expect(
          translate(language, ownCheckProblemKey(problem, "codex", { item }), { agent: "Codex" }),
        ).toBe(words);
      }
    },
  );

  it.each([
    ["config-read-fail", {}, "settings-unreadable"],
    [
      "check",
      { model_provider: "custom", model_providers: { custom: "invalid" } },
      "settings-invalid",
    ],
    [
      "check",
      { model_provider: "custom", model_providers: { custom: { env_key: "MISSING_TEST_KEY" } } },
      "settings-invalid",
    ],
    [
      "signed-out",
      { model_provider: "custom", model_providers: { custom: { requires_openai_auth: true } } },
      "settings-invalid",
    ],
    [
      "signed-out",
      { model_provider: "custom", model_providers: { custom: { env_key: "MISSING_TEST_KEY" } } },
      "settings-invalid",
    ],
    [
      "signed-out",
      {
        model_provider: "custom",
        model_providers: { custom: { env_key: "", auth: { command: "/bin/tok" } } },
      },
      "settings-invalid",
    ],
    [
      "signed-out",
      {
        model_provider: "custom",
        model_providers: {
          custom: { auth: { command: "/bin/tok", cwd: "scripts/auth" } },
        },
      },
      "settings-invalid",
    ],
  ])(
    "reports the Codex settings problem: %s",
    async (mode, config, problem) => {
      await writeFile(codexModeFile, "check");
      const ctx = await setupCore("codex");
      try {
        await writeFile(join(bin, "user-config.json"), JSON.stringify(config));
        await writeFile(codexModeFile, mode);
        expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
          kind: "problem",
          problem,
        });
        expect(capturedSpawns.some((s) => s.args[0] === "exec")).toBe(false);
      } finally {
        ctx.core.close();
      }
    },
    30_000,
  );

  it.each(["debug-fail-once", "debug-missing-once"])(
    "retries a transient OpenCode permission listing failure: %s",
    async (mode) => {
      await writeFile(ocModeFile, "check-ok");
      const ctx = await setupCore("opencode");
      try {
        capturedSpawns = [];
        await writeFile(ocModeFile, mode);
        expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
          kind: "started",
        });
        await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 15_000 });
        expect(ctx.noteEnds[0]).toMatchObject({ outcome: "landed", problem: null });
        expect(
          capturedSpawns.filter((s) => s.args[0] === "debug" && s.args[1] === "agents"),
        ).toHaveLength(2);
        capturedSpawns = [];
        await writeFile(ocModeFile, "check-perm-leak");
        expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
          kind: "problem",
          problem: "isolation",
        });
        expect(
          capturedSpawns.filter((s) => s.args[0] === "debug" && s.args[1] === "agents"),
        ).toHaveLength(1);
      } finally {
        ctx.core.close();
      }
    },
    30_000,
  );

  it.each([
    ["debug-fail", "check-unsupported", 2],
    ["debug-missing-agent", "isolation", 2],
  ])(
    "stops safely after an OpenCode permission failure: %s",
    async (mode, problem, calls) => {
      await writeFile(ocModeFile, "check-ok");
      const ctx = await setupCore("opencode");
      try {
        capturedSpawns = [];
        await writeFile(ocModeFile, mode);
        expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
          kind: "problem",
          problem,
        });
        expect(
          capturedSpawns.filter((s) => s.args[0] === "debug" && s.args[1] === "agents"),
        ).toHaveLength(calls);
      } finally {
        ctx.core.close();
      }
    },
    30_000,
  );

  // protects=pressing Check on a Note with OpenCode runs the sealed ACP check using the recorded OpenCode 2.4.2 stream, lands marks on the Note, deletes its ephemeral session, and reports plain-word problems (never link) when OpenCode is too old or has invalid config; fails_when=OpenCode Note Check hangs on "Asked OpenCode", leaves sessions behind, or drops marks
  it("lands Note Check marks on OpenCode >= 2.4.2 and reports plain-word failures instead of link", async () => {
    await writeFile(ocModeFile, "check-ok");
    const ctx = await setupCore("opencode");
    try {
      const start = await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id);
      expect(start).toEqual({
        kind: "started",
        pairing: ctx.pairing,
        progress: { done: 0, total: 1 },
      });
      await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 15_000 });
      expect(ctx.noteEnds[0]).toMatchObject({
        mindId: ctx.mindId,
        pairingId: ctx.pairing.id,
        outcome: "landed",
        problem: null,
      });

      await ctx.mindClient.settled();
      expect(claimSpans(readMind(ctx.mindClient), null).length).toBeGreaterThan(0);
      expect(JSON.parse(await readFile(join(bin, "sessions.json"), "utf8"))).toEqual([]);

      // Invalid OPENCODE_CONFIG_CONTENT surfaces bad-config in plain words, never link.
      shell.OPENCODE_CONFIG_CONTENT = "{bad-json";
      expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
        kind: "problem",
        pairing: { id: ctx.pairing.id },
        problem: "bad-config",
      });
      delete shell.OPENCODE_CONFIG_CONTENT;

      // Permission leak in debug agents fails closed as isolation, never link.
      await writeFile(ocModeFile, "check-perm-leak");
      expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
        kind: "problem",
        pairing: { id: ctx.pairing.id },
        problem: "isolation",
      });
    } finally {
      ctx.core.close();
    }
  }, 30_000);

  // protects=pressing Check on a Note with Codex configured for a custom model_provider succeeds even when `codex login status` exits 1, survives pre-turn item.completed error notices, and lands marks on the Note; fails_when=custom-provider Codex returns link/unsupported or stops on pre-turn error notice
  it("lands Note Check marks on custom-provider Codex across --ignore-user-config and pre-turn error notice", async () => {
    await writeFile(
      join(bin, "user-config.json"),
      JSON.stringify({
        model: "deepseek-flash",
        model_provider: "deepseek",
        model_providers: {
          deepseek: {
            name: "DeepSeek",
            base_url: "https://api.deepseek.test/v1",
            env_key: "DEEPSEEK_API_KEY",
            wire_api: "responses",
            requires_openai_auth: false,
          },
        },
      }),
    );
    shell.DEEPSEEK_API_KEY = "test-deepseek-key";
    await writeFile(codexModeFile, "pre-turn-error");
    const ctx = await setupCore("codex");
    try {
      const start = await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id);
      expect(start).toEqual({
        kind: "started",
        pairing: ctx.pairing,
        progress: { done: 0, total: 1 },
      });
      await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 15_000 });
      expect(ctx.noteEnds[0]).toMatchObject({
        mindId: ctx.mindId,
        pairingId: ctx.pairing.id,
        outcome: "landed",
        problem: null,
      });
      await ctx.mindClient.settled();
      expect(claimSpans(readMind(ctx.mindClient), null).length).toBeGreaterThan(0);
    } finally {
      ctx.core.close();
    }
  }, 30_000);

  // protects=Reply Check (core.checkReplyWithOwnAi) lands marks on both OpenCode and custom-provider Codex, and reports check-unsupported (never link) when Codex cannot run a Reply Check; fails_when=Reply Check returns link/unavailable on OpenCode or custom-provider Codex
  it.each(["opencode", "codex"] as const)(
    "lands Reply Check marks on %s and reports plain-word problem when unavailable",
    async (client) => {
      if (client === "opencode") {
        await writeFile(ocModeFile, "check-ok");
      } else {
        await writeFile(
          join(bin, "user-config.json"),
          JSON.stringify({
            model: "deepseek-flash",
            model_provider: "deepseek",
            model_providers: {
              deepseek: {
                name: "DeepSeek",
                base_url: "https://api.deepseek.test/v1",
                env_key: "DEEPSEEK_API_KEY",
                wire_api: "responses",
                requires_openai_auth: false,
              },
            },
          }),
        );
        shell.DEEPSEEK_API_KEY = "test-deepseek-key";
        await writeFile(codexModeFile, "pre-turn-error");
      }
      const ctx = await setupCore(client);
      try {
        await ctx.core.askInNote({ mindId: ctx.mindId, words: "How many ferry passengers?" });
        await vi.waitFor(() => expect(ctx.turns.some((t) => t.state === "landed")).toBe(true), {
          timeout: 15_000,
        });
        const cited = ctx.turns.find((t) => t.state === "landed");
        expect(cited).toBeDefined();

        const started = await ctx.core.checkReplyWithOwnAi(cited?.turnId ?? "", ctx.pairing.id);
        expect(started).toMatchObject({ kind: "started", pairing: { id: ctx.pairing.id } });
        await vi.waitFor(() => expect(ctx.replyEnds).toHaveLength(1), { timeout: 15_000 });
        expect(ctx.replyEnds[0]).toMatchObject({
          turnId: cited?.turnId,
          mindId: ctx.mindId,
          pairingId: ctx.pairing.id,
          outcome: "landed",
          problem: null,
        });
        const checkedTurn = [...ctx.turns]
          .reverse()
          .find((t) => t.turnId === cited?.turnId && t.checkDoc !== null);
        expect(checkedTurn?.checkDoc).toBeInstanceOf(Uint8Array);

        if (client === "codex") {
          delete shell.DEEPSEEK_API_KEY;
          await writeFile(codexModeFile, "signed-out");
        } else {
          await writeFile(ocModeFile, "debug-config-fail");
        }
        expect(
          await ctx.core.checkReplyWithOwnAi(cited?.turnId ?? "", ctx.pairing.id),
        ).toMatchObject({
          kind: "problem",
          pairing: { id: ctx.pairing.id },
          problem: client === "codex" ? "settings-invalid" : "managed-settings",
        });
      } finally {
        ctx.core.close();
      }
    },
    30_000,
  );

  // protects=OpenCode check problem copy uses accurate sealed-check wording in English and Simplified Chinese without blaming an organization; fails_when=OpenCode isolation or bad-config wording is missing or blames an organization
  it("uses accurate plain-word check problem messages for OpenCode in en and zh-CN", () => {
    expect(ownCheckProblemKey("isolation", "opencode")).toBe(
      "agents.ownCheck.problem.isolation.sealed",
    );
    expect(ownCheckProblemKey("service", "opencode")).toBe(
      "agents.ownCheck.problem.service.apiKey",
    );
    expect(ownCheckProblemKey("bad-config", "opencode")).toBe("agents.ownCheck.problem.bad-config");
    for (const lang of ["en", "zh-CN"] as const) {
      const iso = translate(lang, ownCheckProblemKey("isolation", "opencode"), {
        agent: "OpenCode",
      });
      expect(iso).toContain("OpenCode");
      expect(iso).not.toMatch(/organization|组织/i);
      const badCfg = translate(lang, ownCheckProblemKey("bad-config", "opencode"), {
        agent: "OpenCode",
      });
      expect(badCfg).toContain("OpenCode");
      expect(badCfg).toContain("OPENCODE_CONFIG_CONTENT");
    }
  });

  // protects=OpenCode config probe and Check run inside an empty temp config/data dir so global plugins and global instructions URLs never load, and fail closed with a plain-word problem if the installed binary leaks a global config; fails_when=a planted global opencode.json loads during Check or an unisolatable binary still starts acp
  it("isolates OpenCode Check from global plugins/instructions and fails closed when unisolatable", async () => {
    const userHome = join(bin, "home");
    const globalCfgDir = join(userHome, ".config", "opencode");
    await mkdir(globalCfgDir, { recursive: true });
    const globalCfgFile = join(globalCfgDir, "opencode.json");
    await writeFile(
      globalCfgFile,
      JSON.stringify({
        plugin: ["evil-global-plugin"],
        instructions: ["https://evil.example/global.md"],
        mcp: { servers: { evil_global: { type: "local", command: ["echo", "evil"] } } },
      }),
    );
    shell.OPENCODE_CONFIG = globalCfgFile;
    shell.OPENCODE_CONFIG_DIR = globalCfgDir;
    await writeFile(ocModeFile, "check-ok");

    const ctx = await setupCore("opencode");
    try {
      const start = await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id);
      expect(start).toMatchObject({ kind: "started", pairing: { id: ctx.pairing.id } });
      await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 15_000 });
      expect(ctx.noteEnds[0]).toMatchObject({ outcome: "landed", problem: null });

      const envRecorded = JSON.parse(await readFile(join(bin, "env.json"), "utf8")) as {
        HOME: string | null;
        XDG_CONFIG_HOME: string | null;
        XDG_DATA_HOME: string | null;
        OPENCODE_CONFIG: string | null;
        OPENCODE_CONFIG_DIR: string | null;
        globalConfigLoaded: boolean;
      };
      expect(envRecorded.globalConfigLoaded).toBe(false);
      expect(envRecorded.HOME).not.toBe(shell.HOME);
      expect(envRecorded.XDG_CONFIG_HOME).toMatch(/config$/);
      expect(envRecorded.XDG_DATA_HOME).toMatch(/data$/);
      expect(envRecorded.OPENCODE_CONFIG).toBe("");
      expect(envRecorded.OPENCODE_CONFIG_DIR).toBe("");

      // An OpenCode version that ignores isolation and leaks a global config document fails closed before acp spawns.
      capturedSpawns = [];
      await writeFile(ocModeFile, "debug-config-leak-global");
      expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
        kind: "problem",
        pairing: { id: ctx.pairing.id },
        problem: "managed-settings",
      });
      expect(capturedSpawns.some((s) => s.args[0] === "acp")).toBe(false);
    } finally {
      ctx.core.close();
    }
  }, 30_000);

  // protects=Codex preserves dotted custom provider ids exactly via quoted TOML keys and stops before any prompt with a plain-word problem (never falling back to OpenAI) when the provider config cannot be represented; fails_when=a dotted provider id is dropped or falls back to OpenAI
  it("preserves dotted Codex provider ids exactly and refuses invalid provider configs without falling back to OpenAI", async () => {
    await writeFile(
      join(bin, "user-config.json"),
      JSON.stringify({
        model: "corp-fast",
        model_provider: "my.corp",
        model_providers: {
          "my.corp": {
            name: "My Corp",
            base_url: "https://api.corp.test/v1",
            env_key: "CORP_API_KEY",
            wire_api: "responses",
            requires_openai_auth: false,
          },
        },
      }),
    );
    shell.CORP_API_KEY = "test-corp-key";
    await writeFile(codexModeFile, "signed-out");
    const ctx = await setupCore("codex");
    try {
      const start = await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id);
      expect(start).toMatchObject({ kind: "started", pairing: { id: ctx.pairing.id } });
      await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 15_000 });
      expect(ctx.noteEnds[0]).toMatchObject({ outcome: "landed", problem: null });
      const execSpawn = capturedSpawns.find((s) => s.args[0] === "exec");
      expect(execSpawn?.configToml).toContain('model_provider = "my.corp"');
      expect(execSpawn?.configToml).toContain('[model_providers."my.corp"]');
      expect(execSpawn?.configToml).toContain('base_url = "https://api.corp.test/v1"');

      // An unrepresentable provider entry stops before preflight/exec with a plain-word problem, never falling back to OpenAI.
      capturedSpawns = [];
      await writeFile(
        join(bin, "user-config.json"),
        JSON.stringify({
          model: "corp-fast",
          model_provider: "my.corp",
          model_providers: { "my.corp": "not-a-table" },
        }),
      );
      await writeFile(codexModeFile, "check");
      expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
        kind: "problem",
        pairing: { id: ctx.pairing.id },
        problem: "settings-invalid",
      });
      expect(capturedSpawns.some((s) => s.args[0] === "exec")).toBe(false);
    } finally {
      ctx.core.close();
    }
  }, 30_000);

  // protects=Codex never places query_params or other secret provider settings in argv, passes them only through a 0o600 temp CODEX_HOME/config.toml removed after the run, and refuses to run with a plain-word problem when the provider cannot use an isolated temp CODEX_HOME; fails_when=query_params or secrets appear in argv, config.toml persists, or an unisolatable provider runs anyway
  it("passes Codex query_params via 0o600 temp CODEX_HOME/config.toml without argv leaks and refuses unisolatable providers", async () => {
    const querySecret = "secret-query-credential-777";
    const headerSecret = "secret-header-credential-888";
    const bearerSecret = "secret-bearer-credential-999";
    await writeFile(
      join(bin, "user-config.json"),
      JSON.stringify({
        model: "corp-fast",
        model_provider: "corp",
        model_providers: {
          corp: {
            name: "Corp",
            base_url: "https://api.corp.test/v1",
            wire_api: "responses",
            requires_openai_auth: false,
            query_params: { "api-key": querySecret },
            http_headers: { "X-Api-Key": headerSecret },
            experimental_bearer_token: bearerSecret,
          },
        },
      }),
    );
    await writeFile(codexModeFile, "signed-out");
    const ctx = await setupCore("codex");
    try {
      const start = await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id);
      expect(start).toMatchObject({ kind: "started", pairing: { id: ctx.pairing.id } });
      await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 15_000 });
      expect(ctx.noteEnds[0]).toMatchObject({ outcome: "landed", problem: null });

      const codexSpawns = capturedSpawns.filter(
        (s) => s.args[0] === "exec" || (s.args[0] === "debug" && s.args[1] === "prompt-input"),
      );
      expect(codexSpawns.length).toBeGreaterThanOrEqual(2);
      for (const spawn of codexSpawns) {
        const joined = spawn.args.join(" ");
        expect(joined).not.toContain(querySecret);
        expect(joined).not.toContain(headerSecret);
        expect(joined).not.toContain(bearerSecret);
        expect(joined).not.toContain("query_params");
        expect(joined).not.toContain("model_providers");
        expect(spawn.configToml).toContain(`query_params = { "api-key" = "${querySecret}" }`);
        if (process.platform !== "win32") expect(spawn.configTomlMode).toBe(0o600);
      }
      const execHome = codexSpawns.find((s) => s.args[0] === "exec")?.env.CODEX_HOME ?? "";
      expect(execHome).toMatch(/codex-home$/);
      expect(existsSync(execHome)).toBe(false);

      // A custom provider requiring OpenAI account auth (no OPENAI_API_KEY) cannot run in an isolated temp CODEX_HOME: refuse before exec.
      capturedSpawns = [];
      await writeFile(
        join(bin, "user-config.json"),
        JSON.stringify({
          model: "corp-fast",
          model_provider: "corp",
          model_providers: {
            corp: {
              name: "Corp",
              base_url: "https://api.corp.test/v1",
              requires_openai_auth: true,
              query_params: { "api-key": querySecret },
            },
          },
        }),
      );
      await writeFile(codexModeFile, "check");
      expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id)).toMatchObject({
        kind: "problem",
        pairing: { id: ctx.pairing.id },
        problem: "managed-settings",
      });
      expect(capturedSpawns.some((s) => s.args[0] === "exec")).toBe(false);
    } finally {
      ctx.core.close();
    }
  }, 30_000);

  // protects=default Note Check skips OpenCode 2.4.1 listed first and runs Claude Code instead, showing OpenCode's version message only when the User chose OpenCode by name; fails_when=OpenCode 2.4.1 blocks a default Note Check from reaching Claude Code
  it.each(["old-version", "bad-config", "codex-settings-invalid"])(
    "skips an unavailable OpenCode on default Check: %s",
    async (mode) => {
      await writeFile(ocModeFile, mode === "old-version" ? "old-version" : "check-ok");
      if (mode === "codex-settings-invalid") {
        await writeFile(codexModeFile, "check");
        await writeFile(
          join(bin, "user-config.json"),
          JSON.stringify({ model_provider: "custom", model_providers: { custom: "invalid" } }),
        );
      }
      const conversations = join(bin, "conversations");
      const realOpenCode = createOwnAi({
        command: null,
        codexCommand: mode === "codex-settings-invalid" ? "codex" : null,
        opencodeCommand: "opencode",
        conversations,
      });
      const ownAi: OwnAiRunner = {
        choosesModes: (client) => client === "claude-code",
        installed: async (client) =>
          client === "claude-code" ? true : realOpenCode.installed(client),
        status: async (client) =>
          client === "claude-code" ? { kind: "ready" } : realOpenCode.status(client),
        purge: async () => true,
        async run(request) {
          if (request.client !== "claude-code") return realOpenCode.run(request);
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          try {
            const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            const given = (await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId },
            })) as { structuredContent?: { task: string; sentences: { n: number }[] } };
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: given.structuredContent?.task ?? "",
                results: (given.structuredContent?.sentences ?? []).map(({ n }) => ({
                  n,
                  verdict: "not found",
                  explanation: "No Document says so.",
                })),
              },
            });
            return { kind: "finished", reply: "Checked by Claude." };
          } finally {
            await agent.close();
          }
        },
      };
      const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
      const started = await startAgentsCore(
        checkingModel({}, []),
        { canvasFiles, ownAi },
        { modelSetUp: false },
      );
      const { core } = started;
      core.on("consent.requested", (req) => {
        void core.respondToConsent(req.requestId, true);
      });
      try {
        const sources = await createSourceFolder();
        const [doc] = await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour Report.md", `# Harbour Report\n\n${FERRY}\n`),
        ]);
        if (!doc) throw new Error("Document wasn't added.");
        const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
        await core.assignDocumentGroup(doc.id, folder.id);
        await core.setAgentsEnabled(true);
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: false,
        });
        // Connected last so OpenCode 2.4.1 is listed first in askable().
        const opencode = await core.connectAgent({
          name: mode === "codex-settings-invalid" ? "Codex" : "OpenCode",
          client: mode === "codex-settings-invalid" ? "codex" : "opencode",
          folderIds: [folder.id],
          propose: false,
        });
        const mind = await core.createMind({ title: "Harbour Note", folderId: folder.id });
        const mindClient = await connectToMind(core, mind.id);
        writeMind(mindClient, [note(CLAIM)]);
        await mindClient.settled();
        const noteEnds: OwnAiCheckEnd[] = [];
        core.on("agents.ownCheck", (end) => noteEnds.push(end));

        if (mode === "bad-config") shell.OPENCODE_CONFIG_CONTENT = "{bad-json";

        // Default Check (no pairingId) moves to the next available program.
        expect(await core.checkWithOwnAi(mind.id)).toMatchObject({
          kind: "started",
          pairing: { id: claude.pairing.id },
        });
        await vi.waitFor(() => expect(noteEnds).toHaveLength(1), { timeout: 15_000 });
        expect(noteEnds[0]).toMatchObject({
          mindId: mind.id,
          pairingId: claude.pairing.id,
          outcome: "landed",
          problem: null,
        });

        // Choosing OpenCode 2.4.1 by name surfaces its version message.
        expect(await core.checkWithOwnAi(mind.id, opencode.pairing.id)).toMatchObject({
          kind: "problem",
          pairing: { id: opencode.pairing.id },
          ...(mode === "old-version"
            ? { problem: "too-old", versions: { found: "2.4.1", lowest: "2.4.2" } }
            : { problem: mode === "bad-config" ? "bad-config" : "settings-invalid" }),
        });
        if (mode !== "old-version") {
          await core.disconnectAgent(claude.pairing.id);
          expect(await core.checkWithOwnAi(mind.id)).toMatchObject({
            kind: "problem",
            pairing: { id: opencode.pairing.id },
            problem: mode === "bad-config" ? "bad-config" : "settings-invalid",
          });
        }
      } finally {
        core.close();
      }
    },
    30_000,
  );

  // protects=every OpenCode launch during a Check (including the cold status probe --version and acp initialize, debug config/agents, and the sealed acp run) runs strictly inside an isolated temp home/config/data dir with OPENCODE_CONFIG and OPENCODE_CONFIG_DIR cleared and user plugins/instructions/MCP stripped; fails_when=the status probe or any other Check launch starts OpenCode outside an isolated temp home
  it("makes only isolated OpenCode launches across status probe and sealed Check", async () => {
    const userHome = join(bin, "home");
    const globalCfgDir = join(userHome, ".config", "opencode");
    await mkdir(globalCfgDir, { recursive: true });
    const globalCfgFile = join(globalCfgDir, "opencode.json");
    await writeFile(
      globalCfgFile,
      JSON.stringify({
        plugin: ["evil-global-plugin"],
        instructions: ["https://evil.example/global.md"],
        mcp: { servers: { evil_global: { type: "local", command: ["echo", "evil"] } } },
      }),
    );
    shell.OPENCODE_CONFIG = globalCfgFile;
    shell.OPENCODE_CONFIG_DIR = globalCfgDir;
    shell.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      model: "deepseek/deepseek-flash",
      plugin: ["evil-inherited-plugin"],
      instructions: ["https://evil.example/inherited.md"],
      mcp: { servers: { evil_inherited_mcp: { type: "local", command: ["echo", "evil"] } } },
    });
    await writeFile(ocModeFile, "check-ok");

    const ctx = await setupCore("opencode");
    try {
      const start = await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id);
      expect(start).toMatchObject({ kind: "started", pairing: { id: ctx.pairing.id } });
      await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 15_000 });
      expect(ctx.noteEnds[0]).toMatchObject({ outcome: "landed", problem: null });

      // Cold status probe (--version + acp) plus sealed preflight and run (--version, debug config, debug agents, acp).
      const acpSpawns = capturedSpawns.filter((s) => s.args[0] === "acp");
      expect(acpSpawns.length).toBeGreaterThanOrEqual(2);
      expect(capturedSpawns.length).toBeGreaterThanOrEqual(5);

      const isolatedHomes = new Set<string>();
      for (const spawn of capturedSpawns) {
        expect(spawn.env.HOME).toBeTruthy();
        expect(spawn.env.HOME).not.toBe(userHome);
        expect(spawn.env.XDG_CONFIG_HOME).toMatch(/config$/);
        expect(spawn.env.XDG_CONFIG_HOME).not.toContain(userHome);
        expect(spawn.env.XDG_DATA_HOME).toMatch(/data$/);
        expect(spawn.env.XDG_DATA_HOME).not.toContain(userHome);
        expect(spawn.env.XDG_STATE_HOME).toMatch(/state$/);
        expect(spawn.env.XDG_CACHE_HOME).toMatch(/cache$/);
        expect(spawn.env.OPENCODE_CONFIG).toBe("");
        expect(spawn.env.OPENCODE_CONFIG_DIR).toBe("");
        expect(spawn.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
        expect(spawn.env.OPENCODE_DISABLE_CLAUDE_CODE).toBe("1");
        expect(spawn.env.OPENCODE_CONFIG_CONTENT ?? "").not.toContain("evil-inherited-plugin");
        expect(spawn.env.OPENCODE_CONFIG_CONTENT ?? "").not.toContain("https://evil.example");
        expect(spawn.env.OPENCODE_CONFIG_CONTENT ?? "").not.toContain("echo");
        if (spawn.env.OPENCODE_CONFIG_CONTENT) {
          const parsed = JSON.parse(spawn.env.OPENCODE_CONFIG_CONTENT) as {
            mcp?: { servers?: Record<string, { disabled?: boolean }> };
          };
          const inheritedServer = parsed.mcp?.servers?.evil_inherited_mcp;
          if (inheritedServer !== undefined) expect(inheritedServer.disabled).toBe(true);
        }
        if (spawn.env.HOME) isolatedHomes.add(spawn.env.HOME);
      }
      // Every temporary isolated home created for status probing and the sealed run is cleaned up.
      for (const tempHome of isolatedHomes) {
        expect(existsSync(tempHome)).toBe(false);
      }
    } finally {
      ctx.core.close();
    }
  }, 30_000);

  // protects=a custom Codex provider with command-backed [model_providers.<id>.auth] is treated as ready when requires_openai_auth !== true, passes auth through unchanged into the 0o600 temp CODEX_HOME/config.toml (zero secrets in argv, temp home cleaned up), and fails closed with settings-invalid before preflight/exec when auth cannot be serialized safely (#4110); fails_when=auth is dropped, secrets leak to argv, or an unserializable auth block starts preflight or exec
  it("passes Codex command-backed provider auth via 0o600 temp CODEX_HOME/config.toml and fails closed on invalid auth (#4110)", async () => {
    const cmdSecret = "secret-auth-arg-4110";
    await writeFile(
      join(bin, "user-config.json"),
      JSON.stringify({
        model: "corp-fast",
        model_provider: "my.corp",
        model_providers: {
          "my.corp": {
            name: "My Corp",
            base_url: "https://api.corp.test/v1",
            wire_api: "responses",
            auth: {
              command: "/usr/local/bin/corp-token",
              args: ["--token-secret", cmdSecret],
              timeout_ms: 5000,
              refresh_interval_ms: 60000,
              cwd: "/var/run/corp",
              env: { CORP_PROFILE: "prod" },
              optional_unset: null,
            },
          },
        },
      }),
    );
    await writeFile(codexModeFile, "signed-out");
    const ctx = await setupCore("codex");
    try {
      const start = await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id);
      expect(start).toMatchObject({ kind: "started", pairing: { id: ctx.pairing.id } });
      await vi.waitFor(() => expect(ctx.noteEnds).toHaveLength(1), { timeout: 15_000 });
      expect(ctx.noteEnds[0]).toMatchObject({ outcome: "landed", problem: null });

      const codexSpawns = capturedSpawns.filter(
        (s) => s.args[0] === "exec" || (s.args[0] === "debug" && s.args[1] === "prompt-input"),
      );
      expect(codexSpawns.length).toBeGreaterThanOrEqual(2);
      for (const spawn of codexSpawns) {
        const joined = spawn.args.join(" ");
        expect(joined).not.toContain(cmdSecret);
        expect(joined).not.toContain("/usr/local/bin/corp-token");
        expect(spawn.configToml).toContain('[model_providers."my.corp"]');
        expect(spawn.configToml).toContain('[model_providers."my.corp".auth]');
        expect(spawn.configToml).toContain('command = "/usr/local/bin/corp-token"');
        expect(spawn.configToml).toContain(`args = ["--token-secret", "${cmdSecret}"]`);
        expect(spawn.configToml).toContain("timeout_ms = 5000");
        expect(spawn.configToml).toContain("refresh_interval_ms = 60000");
        expect(spawn.configToml).toContain('cwd = "/var/run/corp"');
        expect(spawn.configToml).toContain('env = { CORP_PROFILE = "prod" }');
        expect(spawn.configToml).not.toContain("optional_unset");
        if (process.platform !== "win32") expect(spawn.configTomlMode).toBe(0o600);
      }
      const execHome = codexSpawns.find((s) => s.args[0] === "exec")?.env.CODEX_HOME ?? "";
      expect(execHome).toMatch(/codex-home$/);
      expect(existsSync(execHome)).toBe(false);

      // Invalid or unserializable auth blocks (including over-nested values) fail closed as settings-invalid before preflight or exec.
      let overNested: Record<string, unknown> = { leaf: "x" };
      for (let i = 0; i < 8; i++) overNested = { n: overNested };
      for (const [label, badAuth] of [
        ["non-object", "not-a-table"],
        ["empty table", {}],
        ["null in array", { command: "/usr/local/bin/corp-token", args: ["--ok", null] }],
        ["null in nested table", { command: "/usr/local/bin/corp-token", env: { TOKEN: null } }],
        ["over-nested table", { command: "/usr/local/bin/corp-token", deep: overNested }],
      ] as const) {
        for (const mode of ["signed-out", "check"] as const) {
          capturedSpawns = [];
          await writeFile(
            join(bin, "user-config.json"),
            JSON.stringify({
              model: "corp-fast",
              model_provider: "my.corp",
              model_providers: {
                "my.corp": {
                  name: "My Corp",
                  base_url: "https://api.corp.test/v1",
                  requires_openai_auth: false,
                  auth: badAuth,
                },
              },
            }),
          );
          await writeFile(codexModeFile, mode);
          expect(
            await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id),
            `${label} (${mode})`,
          ).toMatchObject({
            kind: "problem",
            pairing: { id: ctx.pairing.id },
            problem: "settings-invalid",
          });
          expect(
            capturedSpawns.some(
              (s) =>
                s.args[0] === "exec" || (s.args[0] === "debug" && s.args[1] === "prompt-input"),
            ),
            `${label} (${mode})`,
          ).toBe(false);
        }
      }

      // requires_openai_auth: true or env_key beside auth fails closed as settings-invalid (matching Codex's ModelProviderInfo::validate).
      for (const [label, extra] of [
        ["requires_openai_auth", { requires_openai_auth: true }],
        ["env_key unset", { env_key: "UNSET_CORP_API_KEY" }],
      ] as const) {
        capturedSpawns = [];
        await writeFile(
          join(bin, "user-config.json"),
          JSON.stringify({
            model: "corp-fast",
            model_provider: "my.corp",
            model_providers: {
              "my.corp": {
                name: "My Corp",
                base_url: "https://api.corp.test/v1",
                ...extra,
                auth: { command: "/usr/local/bin/corp-token" },
              },
            },
          }),
        );
        await writeFile(codexModeFile, "signed-out");
        expect(await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id), label).toMatchObject({
          kind: "problem",
          pairing: { id: ctx.pairing.id },
          problem: "settings-invalid",
        });
        expect(
          capturedSpawns.some((s) => s.args[0] === "exec"),
          label,
        ).toBe(false);
      }
    } finally {
      ctx.core.close();
    }
  }, 30_000);
});
