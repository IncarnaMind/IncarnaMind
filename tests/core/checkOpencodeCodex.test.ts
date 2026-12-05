/**
 * Public-interface Check tests for OpenCode and Codex using recorded event streams from each
 * program (no network, no real API keys): Note Check (`core.checkWithOwnAi`) and Reply Check
 * (`core.checkReplyWithOwnAi`) land marks on OpenCode >= 2.4.2 and on Codex with a custom model
 * provider + pre-turn error notice + benign events, and report plain-word problems (never stuck on
 * "Asked OpenCode" or misleading "Connect it in Settings") when a Check cannot finish.
 */
import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteTurnEvent, OwnAiCheckEnd, ReplyCheckEnd } from "../../src/core/api";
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

beforeAll(async () => {
  await buildAgentShim();
});

beforeEach(async () => {
  bin = await realpath(await mkdtemp(join(tmpdir(), "check-oc-codex-")));
  ocModeFile = join(bin, "oc-mode");
  codexModeFile = join(bin, "codex-mode");
  for (const name of ["opencode", "codex"]) {
    await writeFile(join(bin, name), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, name), 0o755);
    if (process.platform === "win32") await writeFile(join(bin, `${name}.cmd`), "@exit /b 0\r\n");
  }
  shell.PATH = bin;
  shell.HOME = join(bin, "home");
  delete shell.DEEPSEEK_API_KEY;
  delete shell.OPENCODE_CONFIG_CONTENT;

  launch.mockImplementation(
    async (
      command: string,
      args: string[],
      options: { cwd?: string; env?: Record<string, string> },
    ) => {
      const isCodex = command.endsWith("codex") || command.endsWith("codex.cmd");
      const fixture = isCodex ? FAKE_CODEX : FAKE_OPENCODE;
      const modePath = isCodex ? codexModeFile : ocModeFile;
      const child = spawnNode(process.execPath, [fixture, ...args], {
        cwd: options.cwd,
        env: {
          ...process.env,
          HOME: shell.HOME,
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

async function setupCore(client: "opencode" | "codex") {
  const conversations = join(bin, "conversations");
  const realOwnAi = createOwnAi({
    command: null,
    codexCommand: client === "codex" ? "codex" : null,
    opencodeCommand: client === "opencode" ? "opencode" : null,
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
  // protects=pressing Check on a Note with OpenCode runs the sealed ACP check using the recorded OpenCode 2.4.2 stream, lands marks on the Note, deletes its ephemeral session, and reports plain-word problems (never link) when OpenCode is too old or has invalid config; fails_when=OpenCode Note Check hangs on "Asked OpenCode", leaves sessions behind, or drops marks
  it("lands Note Check marks on OpenCode >= 2.4.2 and reports plain-word failures instead of link", async () => {
    await writeFile(ocModeFile, "check-ok");
    const ctx = await setupCore("opencode");
    try {
      const start = await ctx.core.checkWithOwnAi(ctx.mindId, ctx.pairing.id);
      expect(start).toEqual({ kind: "started", pairing: ctx.pairing });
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
      expect(start).toEqual({ kind: "started", pairing: ctx.pairing });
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
        await vi.waitFor(
          () =>
            expect(ctx.turns.some((t) => t.state === "landed" && t.citations.length > 0)).toBe(
              true,
            ),
          { timeout: 15_000 },
        );
        const cited = ctx.turns.find((t) => t.state === "landed" && t.citations.length > 0);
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
          problem: "check-unsupported",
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
});
