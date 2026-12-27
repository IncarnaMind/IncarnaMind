import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { ALL_SHARED_ID } from "../../src/core/api";
import { agentsAdapter } from "../helpers/agents";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";

const race = vi.hoisted(() => ({ target: "", inject: false, written: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: unknown[]) => {
      const before: unknown = await Reflect.apply(actual.readFile, null, args);
      if (args[0] === race.target && race.inject && !race.written) {
        race.written = true;
        const text =
          typeof before === "string" ? before : new TextDecoder().decode(before as Uint8Array);
        const settings = JSON.parse(text) as { mcpServers: Record<string, unknown> };
        settings.mcpServers.other = { type: "stdio", command: "other", args: [], env: {} };
        await actual.writeFile(race.target, `${JSON.stringify(settings)}\n`);
      }
      return before;
    },
  };
});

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
  const { pairing } = await core.setUpAgent({ client: "vscode", folderIds: [ALL_SHARED_ID] });
  const path = join(home, ".copilot", "mcp-config.json");
  return { core, pairing, path, keychain };
}

test.each([false, true])(
  "Disconnect preserves another program's edit before the final read, key unreadable: %s",
  async (unreadable) => {
    const { core, pairing, path, keychain } = await started();
    try {
      if (unreadable) await keychain.delete(`agent-pairing:${pairing.id}`);
      Object.assign(race, { target: path, inject: true, written: false });
      await core.disconnectAgent(pairing.id);
      expect(race.written).toBe(true);
      const remaining = JSON.parse(await readFile(path, "utf8")) as {
        mcpServers: Record<string, { command: string }>;
      };
      expect(Object.keys(remaining.mcpServers)).toEqual(["other"]);
      expect(remaining.mcpServers.other?.command).toBe("other");
    } finally {
      race.target = "";
      core.close();
    }
  },
  60_000,
);

test.each([false, true])(
  "Disconnect removes its unchanged empty file, key unreadable: %s",
  async (unreadable) => {
    const { core, pairing, path, keychain } = await started();
    try {
      if (unreadable) await keychain.delete(`agent-pairing:${pairing.id}`);
      Object.assign(race, { target: path, inject: false, written: false });
      await core.disconnectAgent(pairing.id);
      await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      race.target = "";
      core.close();
    }
  },
  60_000,
);
