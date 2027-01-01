import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_SHARED_ID } from "../../src/core/api";
import { agentsAdapter } from "../helpers/agents";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";

/** Refuses renames to a matching target, as Windows does while another program holds a file open. */
const held = vi.hoisted(() => ({
  target: null as string | null,
  times: 0,
  code: "EPERM",
  asked: 0,
  onRefuse: null as ((attempt: number) => Promise<void>) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (held.target !== null && to === held.target) {
        held.asked++;
        if (held.times > 0) {
          held.times--;
          const attempt = held.asked;
          await held.onRefuse?.(attempt);
          throw Object.assign(new Error("operation not permitted, rename"), { code: held.code });
        }
      }
      return actual.rename(from, to);
    },
  };
});

const resetHeld = () => {
  held.target = null;
  held.times = 0;
  held.code = "EPERM";
  held.asked = 0;
  held.onRefuse = null;
};

const VS_CODE_BEFORE = `${JSON.stringify(
  { mcpServers: { notes: { type: "stdio", command: "notes", args: [], env: {} } } },
  null,
  2,
)}\n`;

const CLAUDE_BEFORE = `${JSON.stringify(
  { userID: "b0ed6c26", mcpServers: { notes: { type: "stdio", command: "n", args: [], env: {} } } },
  null,
  2,
)}\n`;

async function started() {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const keychain = createMemoryKeychain();
  const core = startCore(dataDir, {
    keychain,
    paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
    agents: {
      ...(await agentsAdapter(dataDir)),
      applications: [applications],
      commandFolders: async () => [commands],
    },
  });
  await core.setAgentsEnabled(true);
  return { core, home, dataDir, keychain };
}

describe("Settings files held open for a moment on rename", () => {
  afterEach(() => {
    resetHeld();
  });

  // protects=a settings file held briefly by another program is tried again and succeeds; fails_when=the first EPERM/EACCES/EBUSY stops setup instead of retrying
  it("retries a rename refused twice and succeeds, leaving no temp file beside it", async () => {
    const { core, home } = await started();
    try {
      const folder = join(home, ".copilot");
      const path = join(folder, "mcp-config.json");
      await mkdir(folder, { recursive: true });
      await writeFile(path, VS_CODE_BEFORE);

      held.target = await realpath(path);
      held.times = 2;
      held.code = "EPERM";

      const { result } = await core.setUpAgent({ client: "vscode", folderIds: [ALL_SHARED_ID] });

      expect(result).toEqual({ kind: "wrote", path });
      expect(held.asked).toBe(3);
      const parsed = JSON.parse(await readFile(path, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(Object.keys(parsed.mcpServers).sort()).toEqual(["incarnamind", "notes"]);
      expect(
        (await readdir(folder, { withFileTypes: true }))
          .filter((entry) => !entry.isDirectory())
          .map((entry) => entry.name),
      ).toEqual(["mcp-config.json"]);
    } finally {
      core.close();
    }
  });

  // protects=retrying a held rename still follows a symlink and keeps the target file's permissions; fails_when=the link is overwritten or the mode is reset
  it.skipIf(process.platform === "win32")(
    "follows a symlink and keeps its mode when a held rename retries",
    async () => {
      const { core, home } = await started();
      try {
        const dotfiles = await createTempDataFolder();
        const target = join(dotfiles, "mcp-config.json");
        await writeFile(target, VS_CODE_BEFORE, { mode: 0o640 });
        const link = join(home, ".copilot", "mcp-config.json");
        await mkdir(dirname(link), { recursive: true });
        await symlink(target, link);

        held.target = await realpath(target);
        held.times = 2;
        held.code = "EPERM";

        const { result } = await core.setUpAgent({ client: "vscode", folderIds: [ALL_SHARED_ID] });

        expect(result).toEqual({ kind: "wrote", path: link });
        expect(held.asked).toBe(3);
        expect((await lstat(link)).isSymbolicLink()).toBe(true);
        expect((await stat(target)).mode & 0o777).toBe(0o640);
        const parsed = JSON.parse(await readFile(target, "utf8")) as {
          mcpServers: Record<string, unknown>;
        };
        expect(Object.keys(parsed.mcpServers).sort()).toEqual(["incarnamind", "notes"]);
        expect(await readdir(dotfiles)).toEqual(["mcp-config.json"]);
      } finally {
        core.close();
      }
    },
  );

  // protects=a file held past the wait falls back to paste settings with nothing changed on disk and no file left beside it; fails_when=the file is altered or a temporary or backup file is left behind
  it("falls back to paste settings when rename stays refused, leaving the file untouched and no temp file beside it", async () => {
    const { core, home } = await started();
    try {
      const folder = join(home, ".copilot");
      const path = join(folder, "mcp-config.json");
      await mkdir(folder, { recursive: true });
      await writeFile(path, VS_CODE_BEFORE);

      held.target = await realpath(path);
      held.times = 10_000;
      held.code = "EPERM";

      const { result } = await core.setUpAgent({ client: "vscode", folderIds: [ALL_SHARED_ID] });

      expect(result.kind).toBe("copy");
      if (result.kind === "copy") expect(result.how).toBe("settings");
      expect(held.asked).toBeGreaterThan(1);
      expect(await readFile(path, "utf8")).toBe(VS_CODE_BEFORE);
      expect(
        (await readdir(folder, { withFileTypes: true }))
          .filter((entry) => !entry.isDirectory())
          .map((entry) => entry.name),
      ).toEqual(["mcp-config.json"]);
    } finally {
      core.close();
    }
  });

  // protects=changes the agent writes between two rename tries are kept when IncarnaMind retries; fails_when=IncarnaMind writes over the agent's newer settings with the pre-retry bytes
  it("re-plans and keeps an agent's change made between two rename tries", async () => {
    const { core, home } = await started();
    try {
      const folder = join(home, ".copilot");
      const path = join(folder, "mcp-config.json");
      await mkdir(folder, { recursive: true });
      await writeFile(path, VS_CODE_BEFORE);

      const agentChanged = `${JSON.stringify(
        {
          mcpServers: {
            notes: { type: "stdio", command: "notes", args: [], env: {} },
            other: { type: "stdio", command: "other", args: [], env: {} },
          },
        },
        null,
        2,
      )}\n`;

      held.target = await realpath(path);
      held.times = 1;
      held.code = "EPERM";
      held.onRefuse = async () => {
        await writeFile(path, agentChanged);
      };

      const { result } = await core.setUpAgent({ client: "vscode", folderIds: [ALL_SHARED_ID] });

      expect(result).toEqual({ kind: "wrote", path });
      const parsed = JSON.parse(await readFile(path, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(Object.keys(parsed.mcpServers).sort()).toEqual(["incarnamind", "notes", "other"]);
      expect(
        (await readdir(folder, { withFileTypes: true }))
          .filter((entry) => !entry.isDirectory())
          .map((entry) => entry.name),
      ).toEqual(["mcp-config.json"]);
    } finally {
      core.close();
    }
  });

  // protects=Undo retries a held rename and keeps concurrent agent edits instead of overwriting them; fails_when=Undo fails on a brief hold or overwrites the agent's edit with the old snapshot
  it("retries Undo on a held rename and preserves an agent edit made between tries", async () => {
    const { core, home } = await started();
    try {
      const claudeJson = join(home, ".claude.json");
      await writeFile(claudeJson, CLAUDE_BEFORE);
      const { pairing } = await core.setUpAgent({
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });

      held.target = await realpath(claudeJson);
      held.times = 2;
      held.code = "EACCES";
      await core.undoAgentSetup(pairing.id);

      expect(held.asked).toBe(3);
      expect(await readFile(claudeJson, "utf8")).toBe(CLAUDE_BEFORE);

      // Connect again, then simulate the agent writing its own state between two Undo tries.
      resetHeld();
      const second = await core.setUpAgent({
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const withAgentState = JSON.parse(await readFile(claudeJson, "utf8")) as Record<
        string,
        unknown
      >;
      withAgentState.lastSession = "session-42";

      held.target = await realpath(claudeJson);
      held.times = 1;
      held.code = "EPERM";
      held.onRefuse = async () => {
        await writeFile(claudeJson, `${JSON.stringify(withAgentState, null, 2)}\n`);
      };

      await core.undoAgentSetup(second.pairing.id);

      const afterUndo = JSON.parse(await readFile(claudeJson, "utf8")) as {
        lastSession?: string;
        mcpServers?: Record<string, unknown>;
      };
      expect(afterUndo.lastSession).toBe("session-42");
      expect(Object.keys(afterUndo.mcpServers ?? {})).toEqual(["notes"]);

      // Second-press Undo (undoAgain) also retries a held rename and keeps a concurrent edit.
      resetHeld();
      const third = await core.setUpAgent({ client: "claude-code", folderIds: [ALL_SHARED_ID] });
      const beforeAgain = await readFile(claudeJson, "utf8");
      const again = await core.setUpAgent({ client: "claude-code", folderIds: [ALL_SHARED_ID] });
      held.target = await realpath(claudeJson);
      held.times = 2;
      held.code = "EBUSY";
      await core.undoAgentSetup(again.pairing.id);
      expect(held.asked).toBe(3);
      expect(await readFile(claudeJson, "utf8")).toBe(beforeAgain);
      expect((await core.getAgents()).pairings.map((each) => each.id)).toEqual([third.pairing.id]);
    } finally {
      core.close();
    }
  });

  // protects=Disconnect (both with a readable key and an unreadable key) retries a held rename and preserves concurrent edits; fails_when=Disconnect leaves IncarnaMind behind on a brief hold or overwrites concurrent edits
  it("retries Disconnect on a held rename, preserves concurrent edits, and handles unreadable-key disconnects", async () => {
    const { core, home, keychain } = await started();
    try {
      const folder = join(home, ".copilot");
      const vsPath = join(folder, "mcp-config.json");
      await mkdir(folder, { recursive: true });
      await writeFile(vsPath, VS_CODE_BEFORE);
      const first = await core.setUpAgent({ client: "vscode", folderIds: [ALL_SHARED_ID] });

      const withConcurrent = JSON.parse(await readFile(vsPath, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      withConcurrent.mcpServers.other = { type: "stdio", command: "other", args: [], env: {} };

      held.target = await realpath(vsPath);
      held.times = 1;
      held.code = "EBUSY";
      held.onRefuse = async () => {
        await writeFile(vsPath, `${JSON.stringify(withConcurrent, null, 2)}\n`);
      };

      await core.disconnectAgent(first.pairing.id);
      const afterDisconnect = JSON.parse(await readFile(vsPath, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(Object.keys(afterDisconnect.mcpServers).sort()).toEqual(["notes", "other"]);
      expect(await readdir(folder)).toEqual(["mcp-config.json"]);

      // Unreadable-key Disconnect (takeOutUnread) retries a held rename too.
      resetHeld();
      const claudeJson = join(home, ".claude.json");
      await writeFile(claudeJson, CLAUDE_BEFORE);
      const second = await core.setUpAgent({
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      await keychain.delete(`agent-pairing:${second.pairing.id}`);

      held.target = await realpath(claudeJson);
      held.times = 2;
      held.code = "EPERM";

      const left = await core.disconnectAgent(second.pairing.id);
      expect(left.settingsLeft).toBeUndefined();
      expect(held.asked).toBe(3);
      expect(await readFile(claudeJson, "utf8")).toBe(CLAUDE_BEFORE);
    } finally {
      core.close();
    }
  });
});
