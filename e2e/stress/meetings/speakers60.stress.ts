import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../../src/core/api";
import {
  dismissChatSetup,
  openMeetingSheet,
  recordMeeting,
  setWindowSize,
  stopMeeting,
} from "../../app";
import { buildLongCallTurns, SAMPLE_RATE } from "./audio";
import {
  AUDIO_CACHE_DIR,
  closeMeetingApp,
  configureLocalMeetings,
  createStressFolder,
  findCloudTranscriptionLogLines,
  installScriptedCapture,
  launchMeetingApp,
  readSavedVtt,
  seedSpeechModels,
} from "./harness";

type App = Parameters<typeof installScriptedCapture>[0];

async function rss(app: App) {
  const metrics = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((m) => ({
      type: m.serviceName || m.name || m.type,
      kb: m.memory.workingSetSize,
    })),
  );
  const byType: Record<string, number> = {};
  let total = 0;
  for (const m of metrics) {
    total += m.kb;
    byType[m.type] = (byType[m.type] ?? 0) + m.kb;
  }
  return { total, byType };
}

const mb = (kb: number) => Math.round(kb / 1024);

test("60-minute two-voice call: Stop to the last speaker label, memory, window", async () => {
  test.setTimeout(95 * 60_000);
  const dataDir = await createStressFolder("m687-60min-2voices");
  // Both voices on the other side, so the speaker pass has two voices to tell apart.
  const turns = (await buildLongCallTurns(AUDIO_CACHE_DIR, "en", 60 * 60_000, 1500)).map(
    (turn) => ({ ...turn, side: "them" as const }),
  );
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir);
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);
    await recordMeeting(window);
    const meetingId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    await openMeetingSheet(window);
    await app.evaluate(() => {
      (
        globalThis as unknown as { stressAudio: { setMode(m: "realtime" | "manual"): void } }
      ).stressAudio.setMode("manual");
    });

    const tPush = Date.now();
    const chunkMs = 200;
    const chunkSamples = Math.round((chunkMs * SAMPLE_RATE) / 1000);
    const zero = new Array<number>(chunkSamples).fill(0);
    let pushedMs = 0;
    let recordingPeakKb = 0;
    const send = (sys: number[]) =>
      app.evaluate(
        (_electron, { s, adv }) => {
          (
            globalThis as unknown as {
              stressAudio: { pushChunk(mic: number[], sys: number[], adv: number): unknown };
            }
          ).stressAudio.pushChunk(new Array(s.length).fill(0), s, adv);
        },
        { s: sys, adv: chunkMs },
      );
    for (let ti = 0; ti < turns.length; ti++) {
      const turn = turns[ti];
      if (!turn) continue;
      for (let off = 0; off < turn.samples.length; off += chunkSamples) {
        const slice = Array.from(turn.samples.subarray(off, off + chunkSamples));
        await send(slice.length < chunkSamples ? [...slice, ...zero.slice(slice.length)] : slice);
        pushedMs += chunkMs;
      }
      for (let p = 0; p < Math.round((turn.pauseAfterMs ?? 1000) / chunkMs); p++) {
        await send(zero);
        pushedMs += chunkMs;
      }
      if (ti % 2 === 1) {
        // Keep live text within reach of the pushed audio, as a real call would.
        const deadline = Date.now() + 45_000;
        while (Date.now() < deadline) {
          const end = await window.evaluate(async (id) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const m = (await core.listMeetings()).find((each) => each.id === id);
            return { lines: m?.transcript?.lines ?? 0, state: m?.transcript?.state ?? null };
          }, meetingId);
          const lastEnd = Number(
            (await window
              .getByTestId("transcript-line")
              .last()
              .getAttribute("data-end")
              .catch(() => "0")) ?? "0",
          );
          if (end.state !== "live" || pushedMs - lastEnd < 18_000) break;
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      if (ti % 40 === 0) recordingPeakKb = Math.max(recordingPeakKb, (await rss(app)).total);
    }
    const pushWallMs = Date.now() - tPush;

    await window.evaluate(() => {
      const w = globalThis as unknown as { longTasks: number[] };
      w.longTasks = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) w.longTasks.push(Math.round(entry.duration));
      }).observe({ type: "longtask", buffered: false });
    });

    await stopMeeting(window);
    const tStop = Date.now();
    let savedMs = -1;
    let separatingFromMs = -1;
    let doneMs = -1;
    let peak = { total: 0, byType: {} as Record<string, number> };
    const frames: number[] = [];
    const calls: number[] = [];
    const keys: number[] = [];
    let lastKeyAt = 0;
    let final: unknown = null;
    while (Date.now() - tStop < 60 * 60_000) {
      const t0 = Date.now();
      const meeting = await window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.id === id) ?? null;
      }, meetingId);
      calls.push(Date.now() - t0);
      frames.push(
        await window.evaluate(
          () =>
            new Promise<number>((resolve) => {
              const start = performance.now();
              requestAnimationFrame(() => resolve(Math.round(performance.now() - start)));
            }),
        ),
      );
      const sample = await rss(app);
      if (sample.total > peak.total) peak = sample;
      const at = Date.now() - tStop;
      const transcript = meeting?.transcript;
      if (savedMs < 0 && transcript?.state === "saved") savedMs = at;
      if (separatingFromMs < 0 && transcript?.separating) separatingFromMs = at;
      if (transcript?.state === "saved" && !transcript.separating && savedMs >= 0) {
        doneMs = at;
        final = transcript;
        break;
      }
      if (Date.now() - lastKeyAt > 10_000) {
        lastKeyAt = Date.now();
        // A keystroke into a field of the page, timed until it shows.
        const box = window.locator("#probe687");
        if ((await box.count()) === 0) {
          await window.evaluate(() => {
            const input = document.createElement("input");
            input.id = "probe687";
            input.style.cssText =
              "position:fixed;left:0;bottom:0;width:40px;height:16px;z-index:99999";
            document.body.append(input);
          });
        }
        const k0 = Date.now();
        await box.press("a");
        await expect(box).toHaveValue(/a$/, { timeout: 60_000 });
        keys.push(Date.now() - k0);
        await box.fill("");
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    const longTasks = await window.evaluate(
      () => (globalThis as unknown as { longTasks: number[] }).longTasks,
    );

    const { cues } = await readSavedVtt(dataDir, meetingId);
    const documentId = (final as { documentId?: string } | null)?.documentId ?? "";
    const told = await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const found = (await core.listDocuments()).find((each) => each.id === id);
      return found ? { speakers: found.speakers } : null;
    }, documentId);
    const lines = told?.speakers?.lines ?? {};
    const diagText = await readFile(join(dataDir, "diag687.log"), "utf8").catch(() => "none");
    const logText = await readFile(join(dataDir, "logs", "incarnamind.log"), "utf8").catch(
      () => "",
    );
    console.log(`DIAG687\n${diagText}`);
    console.log(
      `LOG687\n${logText
        .split("\n")
        .filter((line) => /speaker|transcript\.(saved|finish)/i.test(line))
        .slice(0, 40)
        .join("\n")}`,
    );
    const voiceOf = (text: string) => {
      const lower = text.toLowerCase();
      for (const turn of turns) {
        for (const word of turn.keywords ?? []) {
          if (lower.includes(word.toLowerCase())) return turn.voice;
        }
      }
      return null;
    };
    const table = new Map<string, Map<string, number>>();
    let known = 0;
    for (const cue of cues) {
      const voice = voiceOf(cue.text);
      if (!voice) continue;
      known++;
      const label =
        (cue.speaker && lines[`${Math.round(cue.startMs)} ${cue.speaker}`]) ?? cue.speaker ?? "?";
      const row = table.get(label) ?? new Map<string, number>();
      row.set(voice, (row.get(voice) ?? 0) + 1);
      table.set(label, row);
    }
    let right = 0;
    for (const row of table.values()) right += Math.max(...row.values());
    const sorted = (list: number[]) => list.toSorted((a, b) => a - b);
    const p = (list: number[], q: number) => sorted(list)[Math.floor((list.length - 1) * q)] ?? 0;

    const result = {
      meetingMinutes: Math.round(pushedMs / 60_000),
      pushWallMin: Math.round(pushWallMs / 60_000),
      stopToSavedSec: Math.round(savedMs / 1000),
      separatingFromSec: Math.round(separatingFromMs / 1000),
      stopToLastLabelSec: Math.round(doneMs / 1000),
      documentFound: told !== null,
      speakerLines: Object.keys(lines).length,
      speakerLabels: told?.speakers?.labels ?? null,
      problem: (final as { problem?: unknown } | null)?.problem ?? null,
      labels: Object.fromEntries(
        [...table].map(([label, row]) => [label, Object.fromEntries(row)]),
      ),
      labelledRight: known > 0 ? Math.round((right / known) * 1000) / 1000 : null,
      cues: cues.length,
      recordingPeakMb: mb(recordingPeakKb),
      afterStopPeakMb: mb(peak.total),
      afterStopPeakByTypeMb: Object.fromEntries(
        Object.entries(peak.byType).map(([type, kb]) => [type, mb(kb)]),
      ),
      frameMs: { p50: p(frames, 0.5), p95: p(frames, 0.95), max: Math.max(...frames) },
      bridgeMs: { p50: p(calls, 0.5), p95: p(calls, 0.95), max: Math.max(...calls) },
      keystrokeMs: keys.length
        ? { p50: p(keys, 0.5), max: Math.max(...keys), n: keys.length }
        : null,
      longTasks: {
        count: longTasks.length,
        over200: longTasks.filter((d) => d > 200).length,
        max: Math.max(0, ...longTasks),
      },
      cloudLines: await findCloudTranscriptionLogLines(dataDir),
    };
    console.log(`MEASURE687 ${JSON.stringify(result)}`);
    expect(doneMs).toBeGreaterThan(0);
  } finally {
    await closeMeetingApp(app, dataDir);
  }
});
