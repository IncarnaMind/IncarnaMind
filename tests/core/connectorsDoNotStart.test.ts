import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  logFileIn,
  serverStarts,
  testProcesses,
  tideServer,
  waitForState,
} from "../helpers/connectors";
import {
  createMemoryKeychain,
  createTempDataFolder,
  queryDatabase,
  startCore,
} from "../helpers/core";
import { startFakeRemote } from "../helpers/remoteMcp";

describe("Enabled Connectors from an earlier version do not start with the app (#4689)", () => {
  test("opening a data folder with enabled local and remote Connectors starts no process, sends no request, and leaves their rows untouched", async () => {
    const fake = await startFakeRemote();
    onTestFinished(() => fake.close());
    fake.open = true;

    const dataDir = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const logFile = logFileIn(dataDir);

    const earlier = startCore(dataDir, { keychain, processes: testProcesses() });
    const local = await earlier.addConnector(tideServer(logFile));
    const remote = await earlier.addConnector({ name: "Wiki", url: fake.url });
    await waitForState(earlier, local.id, "ready");
    await waitForState(earlier, remote.id, "ready");
    earlier.close();

    const rowsBefore = queryDatabase<Record<string, unknown>>(
      dataDir,
      "SELECT * FROM connectors ORDER BY id",
    );
    expect(rowsBefore).toHaveLength(2);
    expect(rowsBefore.every((row) => row.enabled === 1 && row.deleted_at === null)).toBe(true);

    const startsBefore = await serverStarts(logFile);
    const requestsBefore = fake.requests.length;

    const realProcesses = testProcesses();
    const spawn = vi.fn(realProcesses.spawn);
    const reopened = startCore(dataDir, {
      keychain,
      processes: { ...realProcesses, spawn },
    });

    const listed = await reopened.listConnectors();
    expect(listed.map((each) => ({ id: each.id, enabled: each.enabled }))).toEqual(
      expect.arrayContaining([
        { id: local.id, enabled: true },
        { id: remote.id, enabled: true },
      ]),
    );

    // Let any microtasks or scheduled startup work settle.
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(spawn).not.toHaveBeenCalled();
    expect(await serverStarts(logFile)).toEqual(startsBefore);
    expect(fake.requests).toHaveLength(requestsBefore);
    expect(
      queryDatabase<Record<string, unknown>>(dataDir, "SELECT * FROM connectors ORDER BY id"),
    ).toEqual(rowsBefore);
  });
});
