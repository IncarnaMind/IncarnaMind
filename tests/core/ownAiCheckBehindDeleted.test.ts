/**
 * A request waiting behind another Note's check of the same program (#4213): when the Note that
 * started the check deletes its conversation, stops it or is deleted, the waiting one still
 * starts and lands, on the fake Codex and OpenCode, from the public interface.
 */
import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteTurnEvent } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { createOwnAi } from "../../src/main/ownAi";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }) as Record<string, string>);
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({ spawn: launch, environment: async () => shell }),
}));

const FAKE_OPENCODE = join(__dirname, "../../e2e/fixtures/fakeOpenCode.mjs");
const FAKE_CODEX = join(__dirname, "../../e2e/fixtures/fakeCodex.mjs");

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

async function setup(client: "opencode" | "codex") {
  const ownAi = createOwnAi({
    command: null,
    codexCommand: client === "codex" ? "codex" : null,
    opencodeCommand: client === "opencode" ? "opencode" : null,
    conversations: join(bin, "conversations"),
  });
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { canvasFiles, ownAi, conversationFiles: false },
    { modelSetUp: false },
  );
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: client === "opencode" ? "OpenCode" : "Codex",
    client,
    folderIds: [folder.id],
    propose: true,
  });
  const first = await core.createMind({ title: "Harbour Note", folderId: folder.id });
  const second = await core.createMind({ title: "Ferry Note", folderId: folder.id });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));
  return { core, pairingId: pairing.id, first: first.id, second: second.id, turns };
}

describe("a request waiting behind another Note's check of the same program (#4213)", () => {
  // protects=the second Note's request, sent while the first Note's request still has its program checked, starts and lands when the first Note's conversation is deleted, stopped, or its Note deleted; fails_when=it waits for ever behind the first one
  it.each([
    ["codex", "conversation deleted"],
    ["codex", "stopped"],
    ["codex", "Note deleted"],
    ["opencode", "conversation deleted"],
    ["opencode", "stopped"],
    ["opencode", "Note deleted"],
  ] as const)(
    "%s: the second Note's request lands, the first one's %s",
    async (client, how) => {
      await writeFile(
        client === "codex" ? codexModeFile : ocModeFile,
        client === "codex" ? "slow-login:1500" : "debug-slow",
      );
      const env = await setup(client);
      try {
        const first = env.core.askInNote({
          mindId: env.first,
          words: "Sum up the harbour plan",
          pairingId: env.pairingId,
        });
        await vi.waitFor(() =>
          expect(env.turns.some((each) => each.mindId === env.first)).toBe(true),
        );
        const conversationId = env.turns.find((each) => each.mindId === env.first)?.conversationId;
        const second = env.core.askInNote({
          mindId: env.second,
          words: "Sum up the ferry plan",
          pairingId: env.pairingId,
        });
        if (how === "conversation deleted")
          await env.core.deleteNoteConversation(conversationId ?? "");
        if (how === "stopped") await env.core.stopInNote(conversationId ?? "");
        if (how === "Note deleted") await env.core.deleteMind(env.first);
        await first;
        const started = await second;
        expect(started.kind).toBe("started");
        if (started.kind !== "started") return;
        await vi.waitFor(
          () =>
            expect(
              env.turns.find((each) => each.turnId === started.turnId && each.state !== "working"),
            ).toMatchObject({ state: "landed" }),
          { timeout: 20_000 },
        );
        expect(await env.core.noteRunningTurns()).toEqual([]);
      } finally {
        env.core.close();
      }
    },
    40_000,
  );
});
