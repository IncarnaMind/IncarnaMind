import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  noteAskBox,
  openKestrelNote,
  pointAndClick,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { installAcpDryRunShim } from "./ownAiStandIn";

// Probe only, never merged: the first Send after a restart, from the Send key to the turn's first
// event, its first reply words and its end, with the scripted ACP stand-in as Antigravity.

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const FERRY = "The 07:40 crossing leaves from Pier 2.";
const REST = "hen does the first crossing leave?";

const bridge = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

async function landed(window: Page, mindId: string, count: number) {
  const ended = async () =>
    (await (await bridge(window)).evaluate((c, id) => c.noteTurnsForMind(id), mindId)).filter(
      (turn) =>
        turn.outcome === "landed" || turn.outcome === "failed" || turn.outcome === "stopped",
    ).length;
  try {
    await expect.poll(ended, { timeout: 60_000 }).toBeGreaterThanOrEqual(count);
  } catch (error) {
    const turns = await (await bridge(window)).evaluate((c, id) => c.noteTurnsForMind(id), mindId);
    await writeFile(test.info().outputPath("turns.json"), JSON.stringify(turns, null, 2));
    await window.screenshot({ path: test.info().outputPath("screen.png") });
    throw error;
  }
}

/** The stand-in asks before running a command: allowed at once, the same on every arm. */
async function allowAsks(window: Page) {
  await window.evaluate(() => {
    const g = globalThis as unknown as { incarnamind: CoreBridge };
    const answered = new Set<string>();
    g.incarnamind.on("agents.noteTurn", (turn) => {
      for (const question of turn.questions) {
        if (answered.has(question.id)) continue;
        answered.add(question.id);
        const allow = question.answers.find((answer) => answer.includes("allow")) ?? "once";
        void g.incarnamind.answerInNote(turn.conversationId, question.id, allow);
      }
    });
  });
}

test("first Send after a restart", async () => {
  test.setTimeout(180_000);
  const dataDir = env("PROBE_DATA");
  const agy = await installAcpDryRunShim(env("PROBE_BIN"));
  const saved = join(dataDir, "probe.json");
  const { app, window } = await launchApp(dataDir, {
    extraEnv: { INCARNAMIND_TEST_OWN_ANTIGRAVITY: agy },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    await allowAsks(window);
    if (process.env.PROBE_MODE === "setup") {
      const doc = join(env("PROBE_SOURCES"), "Harbour.md");
      await writeFile(doc, `# Harbour\n\n${FERRY}\n`);
      const folderId = await (await bridge(window)).evaluate(async (c, file) => {
        const folder = await c.createLibraryGroup({ name: "Kestrel Bay", description: "" });
        await c.addDocuments([file], { groupId: folder.id });
        await c.setOwnAiProgram("antigravity", true);
        return folder.id;
      }, doc);
      await expectReadyDocuments(window, 1);
      const mindId = await writeNote(window, "Harbour notes", [{ text: FERRY }], { folderId });
      await openKestrelNote(window, mindId);
      const input = noteAskBox(window).getByTestId("note-ask-input");
      await pointAndClick(window, input);
      await window.keyboard.type("When does the office open?");
      await window.keyboard.press("Enter");
      await landed(window, mindId, 1);
      await writeFile(saved, JSON.stringify({ mindId }));
      return;
    }

    const { mindId } = JSON.parse(await readFile(saved, "utf8")) as { mindId: string };
    await openKestrelNote(window, mindId);
    const before = (
      await (await bridge(window)).evaluate((c, id) => c.noteTurnsForMind(id), mindId)
    ).length;
    // The same settling time on every arm, so start-up work is behind the Send on none.
    await window.waitForTimeout(3_000);
    await window.evaluate(() => {
      const g = globalThis as unknown as {
        incarnamind: CoreBridge;
        probe: Record<string, number | string | null>;
      };
      const probe: Record<string, number | string | null> = {
        send: null,
        started: null,
        reply: null,
        end: null,
        state: null,
        turnId: null,
      };
      g.probe = probe;
      const old = new Set<string>();
      void g.incarnamind.noteRunningTurns().then((turns) => {
        for (const turn of turns) old.add(turn.turnId);
      });
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "Enter" && probe.send === null) probe.send = performance.now();
        },
        true,
      );
      g.incarnamind.on("agents.noteTurn", (turn) => {
        if (probe.send === null || old.has(turn.turnId)) return;
        if (probe.turnId !== null && probe.turnId !== turn.turnId) return;
        const now = performance.now();
        probe.turnId = turn.turnId;
        probe.started ??= now;
        if (turn.reply.trim() !== "") probe.reply ??= now;
        if (turn.state !== "working" && probe.end === null) {
          probe.end = now;
          probe.state = turn.state;
        }
      });
    });
    const pause = Number(env("PROBE_PAUSE_MS"));
    const input = noteAskBox(window).getByTestId("note-ask-input");
    await pointAndClick(window, input);
    await window.keyboard.type("W");
    const first = Date.now();
    await window.keyboard.insertText(REST);
    await window.waitForTimeout(Math.max(0, pause - (Date.now() - first)));
    await window.keyboard.press("Enter");
    await landed(window, mindId, before + 1);
    await expect
      .poll(
        () =>
          window.evaluate(
            () => (globalThis as unknown as { probe: { end: number | null } }).probe.end,
          ),
        {
          timeout: 30_000,
        },
      )
      .not.toBeNull();
    const probe = await window.evaluate(
      () => (globalThis as unknown as { probe: Record<string, number | string | null> }).probe,
    );
    const since = (at: number | string | null | undefined) =>
      typeof at === "number" && typeof probe.send === "number" ? Math.round(at - probe.send) : null;
    const row = {
      arm: env("PROBE_ARM"),
      pauseMs: pause,
      round: Number(env("PROBE_ROUND")),
      startedMs: since(probe.started),
      firstWordsMs: since(probe.reply),
      endMs: since(probe.end),
      state: probe.state,
    };
    await appendFile(env("PROBE_OUT"), `${JSON.stringify(row)}\n`);
    expect(row.state).toBe("landed");
  } finally {
    await app.close();
  }
});
