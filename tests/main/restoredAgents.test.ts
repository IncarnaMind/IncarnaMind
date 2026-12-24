import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { restoreLibraryCopy } from "../../src/main/libraryAside";
import { libraryCopiesIn, makeLibraryCopy } from "../../src/main/libraryCopyFiles";
import { createFileKeychain, SECRETS_FILE } from "../../src/main/secretsFile";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createFakeCipher } from "../helpers/cipher";
import { createTempDataFolder } from "../helpers/core";
import { judging, runner, STATIONS, written } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

it("an AI disconnected after the copy was made reads nothing once it is restored, on its own or run by IncarnaMind", async () => {
  const secrets = join(await createTempDataFolder(), SECRETS_FILE);
  const keychain = createFileKeychain(secrets, createFakeCipher());
  const { adapter, runs } = runner(judging({ drawn: [], bytes: [] }));
  const before = await written(adapter, STATIONS.slice(0, 2), { overrides: { keychain } });
  const kept = await before.core.connectAgent({ name: "Cursor" });
  const [claude] = (await before.core.getAgents()).pairings.filter(
    ({ name }) => name === "Claude Code",
  );
  if (!claude) throw new Error("Claude Code isn't connected.");
  const launch = await before.core.getAgentLaunch(claude.id);
  await (await connectLegacyAgent(launch)).close();

  expect(makeLibraryCopy(before.dataDir)).toEqual({ outcome: "made" });
  await before.core.checkWithOwnAi(before.mindId);
  await before.ended();
  expect(runs).toHaveLength(1);
  await before.core.disconnectAgent(claude.id);
  await before.core.close();
  await copyFile(secrets, join(before.dataDir, SECRETS_FILE));
  const [copy] = libraryCopiesIn(before.dataDir);
  if (!copy) throw new Error("No copy.");
  restoreLibraryCopy(before.dataDir, copy);

  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: adapter, keychain },
    { modelSetUp: false, dataDir: before.dataDir },
  );
  await expect.poll(async () => (await core.getAgents()).enabled).toBe(true);
  expect((await core.getAgents()).pairings.map(({ id }) => id)).toEqual([kept.pairing.id]);
  await expect(connectLegacyAgent(launch)).rejects.toThrow(/no longer connected/);
  await (await connectLegacyAgent(await core.getAgentLaunch(kept.pairing.id))).close();
  await core.checkWithOwnAi(before.mindId);
  expect(runs).toHaveLength(1);
});
