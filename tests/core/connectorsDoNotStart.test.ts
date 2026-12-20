import { describe, expect, onTestFinished, test, vi } from "vitest";
import { answerEnded } from "../helpers/citations";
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
import { scriptedModel } from "../helpers/models";
import { startFakeRemote } from "../helpers/remoteMcp";
import { importSkill, simpleSkillMd, writeFolder } from "../helpers/skills";
import { transcribingCore, until } from "../helpers/transcription";

const REMOTE_ORIGIN = "https://wiki.example.test";
const REMOTE_URL = `${REMOTE_ORIGIN}/mcp`;

describe("Enabled Connectors and Skill scripts do not start or run (#4689)", {
  timeout: 30_000,
}, () => {
  test("opening a data folder with enabled local and remote Connectors, asking in a call, toggling Local mode and changing consent start nothing, offer no Connector or script Tool, and leave rows untouched", async () => {
    const fake = await startFakeRemote();
    onTestFinished(() => fake.close());
    fake.open = true;

    const connectorFetch: typeof fetch = (input, init) => {
      const requested = new URL(input instanceof Request ? input.url : String(input));
      if (requested.origin === REMOTE_ORIGIN) {
        const local = new URL(fake.url);
        requested.protocol = local.protocol;
        requested.hostname = local.hostname;
        requested.port = local.port;
        return fetch(requested, init);
      }
      return fetch(input, init);
    };

    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const keychain = createMemoryKeychain();
    const logFile = logFileIn(dataDir);

    const earlier = startCore(dataDir, {
      keychain,
      processes: testProcesses(),
      connectorFetch,
    });
    await earlier.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    await earlier.updateSettings({ device: { skillScriptsEnabled: true } });
    const local = await earlier.addConnector(tideServer(logFile));
    const remote = await earlier.addConnector({ name: "Wiki", url: REMOTE_URL });
    await waitForState(earlier, local.id, "ready");
    await waitForState(earlier, remote.id, "ready");
    await importSkill(
      earlier,
      await writeFolder(sources, "toolbox", {
        "SKILL.md": simpleSkillMd("toolbox", "Small scripts for tests."),
        "scripts/echo.js": 'console.log("ran");\n',
      }),
    );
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
    const seenTools: string[][] = [];
    const model = scriptedModel(
      (call) => {
        seenTools.push(call.tools);
        return { text: "★ Let me confirm by Friday\n→ keeps it moving" };
      },
      { judgesItsAnswers: true },
    );

    const { core: reopened } = await transcribingCore(dataDir, {
      model,
      keychain,
      adapters: {
        processes: { ...realProcesses, spawn },
        connectorFetch,
      },
    });

    const listed = await reopened.listConnectors();
    expect(listed.map((each) => ({ id: each.id, enabled: each.enabled }))).toEqual(
      expect.arrayContaining([
        { id: local.id, enabled: true },
        { id: remote.id, enabled: true },
      ]),
    );

    const meeting = await reopened.createMeeting();
    await reopened.startMeeting({ meetingId: meeting.id, systemAudio: true });
    await until(reopened, meeting.id, (transcript) => transcript.state === "live");

    // (a) A question typed during a call.
    const typed = await reopened.askMeetingQuestion({
      meetingId: meeting.id,
      text: "Check the tides and wiki and run a script.",
    });
    if (!typed.asked) throw new Error(`Not asked: ${JSON.stringify(typed)}`);
    expect((await answerEnded(reopened, typed.answerId)).event).toBe("finished");

    // (b) A help button during a call.
    const button = await reopened.askMeetingHelp({ meetingId: meeting.id, kind: "say" });
    if (!button.asked) throw new Error(`Not asked: ${JSON.stringify(button)}`);
    expect((await answerEnded(reopened, button.answerId)).event).toBe("finished");

    // (c) Local mode turned on and off.
    await reopened.setLocalOnly(true);
    await reopened.setLocalOnly(false);

    // (d) Connector consent revoked, restored, and allowed again.
    const revokedAt = await reopened.revokeConsent("connectors", REMOTE_ORIGIN);
    if (revokedAt) await reopened.restoreConsent("connectors", REMOTE_ORIGIN, revokedAt);
    await reopened.revokeConsent("connectors", REMOTE_ORIGIN);
    await reopened.allowDataFlow("connectors", REMOTE_ORIGIN);

    // Let any microtasks or scheduled work settle.
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(seenTools.length).toBeGreaterThanOrEqual(2);
    for (const tools of seenTools) {
      expect(tools.some((name) => name.startsWith("tides__") || name.startsWith("wiki__"))).toBe(
        false,
      );
      expect(tools).not.toContain("run_skill_script");
    }
    expect(spawn).not.toHaveBeenCalled();
    expect(await serverStarts(logFile)).toEqual(startsBefore);
    expect(fake.requests).toHaveLength(requestsBefore);
    expect(
      queryDatabase<Record<string, unknown>>(dataDir, "SELECT * FROM connectors ORDER BY id"),
    ).toEqual(rowsBefore);

    reopened.close();
  });
});
