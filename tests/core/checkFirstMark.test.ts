/**
 * First-mark latency and live progress for background whole-Note Checks (#4036):
 * - By default (`checkFirstDraw = 3`, `checkFirstDrawFirstSessionOnly` off), every session's first
 *   draw takes 3 sentences and later draws take full pages, identical to main.
 * - With `checkFirstDrawFirstSessionOnly: true`, only the first arriving draw in a shared Check
 *   takes `checkFirstDraw` (1, 2, or 3); parallel sibling sessions, follow-up pages, and recovery
 *   workers take full pages (`NEXT_DRAW = 10`, bound-fitted).
 * - Notes with 3 or fewer sentences finish in one turn even when `checkFirstDraw` is 1 or 2.
 * - Progress starts at `0 / total` as soon as the run starts, and moves right after marks land
 *   (before the next draw's Passage searches complete).
 * - Held sentences show `mindCheck.early` checking marks (zero Yjs writes), hydrate mid-run via
 *   `listRunningChecks()`, follow edits, vanish immediately when edited or deleted, clear on land
 *   / give-back / Stop / failure / end, and stay strictly isolated across two Notes checking at once.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type {
  MindCheckEarly,
  OwnAiCheckEnd,
  OwnAiCheckProgress,
  OwnAiCheckStarted,
} from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import {
  called,
  gate,
  judging,
  LOG,
  mindIdOf,
  runner,
  STATIONS,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";

const ZH_LOG = Array.from(
  { length: 40 },
  (_, at) => `第 ${at + 1} 号泊位在三月记录了 ${at + 11} 次高潮水位。`,
);

describe("background Check first draw, early checking marks, and immediate progress (#4036)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=defaults match main so a 60-sentence Note with four parallel sessions draws 3 sentences on every session's first draw; fails_when=default sibling draws diverge from [3, 3, 3, 3]
  it("keeps every session's first draw at 3 by default on a 60-sentence Note", async () => {
    const allDrew = gate();
    const firstDraws: number[] = [];
    const lines = Array.from(
      { length: 60 },
      (_, at) => `Berth ${at + 1} recorded ${at + 11} high tides in March.`,
    );
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const first = await called(agent, "check_mind_yourself", { mindId });
      firstDraws.push(first.given.sentences?.length ?? 0);
      if (firstDraws.length >= 4) allDrew.open();
      await allDrew.shut;
      let given = first.given;
      while ((given.sentences ?? []).length > 0 && given.task) {
        const rep = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: supportedFrom(given),
        });
        given = rep.given;
      }
      return { kind: "finished", reply: "" };
    });

    const { core, mindId, ended } = await written(run.adapter, lines, { log: lines });
    await core.checkItem({ item: { kind: "note", mindId } });
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(firstDraws).toEqual([3, 3, 3, 3]);
  }, 60_000);

  // protects=with checkFirstDrawFirstSessionOnly enabled, only the first arriving session takes checkFirstDraw (even when worker 2 beats worker 1) while every other session and follow-up draw takes full pages in EN and ZH; fails_when=a later session takes a small draw or worker 1 steals the small draw after worker 2 arrived first
  it.each([
    { lang: "en", lines: STATIONS.slice(0, 32), log: LOG, firstDraw: 1 },
    { lang: "zh-CN", lines: ZH_LOG.slice(0, 32), log: ZH_LOG, firstDraw: 2 },
  ])(
    "gives checkFirstDraw=$firstDraw to whichever session arrives first ($lang) and full pages to the rest when checkFirstDrawFirstSessionOnly is enabled",
    async ({ lines, log: docLog, firstDraw }) => {
      const worker2Drew = gate();
      const allDrew = gate();
      let runSeq = 0;
      const drawn = new Set<number>();
      const draw0ByRun: { seq: number; count: number }[] = [];

      const run = runner(async (agent, request) => {
        const seq = ++runSeq;
        // Force worker 2 to beat every sibling to check_mind_yourself (the Claude Code parallel race).
        if (seq !== 2) await worker2Drew.shut;
        const mindId = mindIdOf(request);
        const first = await called(agent, "check_mind_yourself", { mindId });
        draw0ByRun.push({ seq, count: first.given.sentences?.length ?? 0 });
        if (seq === 2) worker2Drew.open();
        drawn.add(seq);
        if (drawn.has(1) && drawn.has(2)) allDrew.open();
        await allDrew.shut;

        let given = first.given;
        while ((given.sentences ?? []).length > 0 && given.task) {
          const rep = await called(agent, "report_check", {
            mindId,
            task: given.task,
            results: supportedFrom(given),
          });
          given = rep.given;
        }
        return { kind: "finished", reply: "" };
      });

      const { core, mindId, ended, marks } = await written(run.adapter, lines, {
        log: docLog,
        overrides: { checkFirstDraw: firstDraw, checkFirstDrawFirstSessionOnly: true },
      });

      await core.checkItem({ item: { kind: "note", mindId } });
      expect(await ended()).toEqual([
        expect.objectContaining({ mindId, outcome: "landed", problem: null }),
      ]);
      expect(await marks()).toEqual(lines.map((line) => [line, "supported"]));

      const worker2 = draw0ByRun.find((each) => each.seq === 2);
      const worker1 = draw0ByRun.find((each) => each.seq === 1);
      expect(worker2?.count).toBe(firstDraw);
      // Worker 1 arrived second, so it receives a full page (> firstDraw, up to 10 bound-fitted).
      expect(worker1?.count).toBeGreaterThan(firstDraw);
    },
    60_000,
  );

  // protects=a Note of 3 sentences or fewer finishes in one turn even when checkFirstDraw is 1, while a 4-sentence Note splits draw 0 to 1; fails_when=a tiny Note pays an extra LLM round-trip
  it("keeps 3-sentence Notes in one turn when checkFirstDraw=1, in English and Chinese", async () => {
    for (const [lines, docLog] of [
      [STATIONS.slice(0, 3), LOG],
      [ZH_LOG.slice(0, 3), ZH_LOG],
    ] as const) {
      const drawnSizes: number[] = [];
      const run = runner(async (agent, request) => {
        const mine = { drawn: [] as string[][], bytes: [] as number[] };
        const end = await judging(mine)(agent, request);
        drawnSizes.push(...mine.drawn.map((batch) => batch.length));
        return end;
      });
      const { core, mindId, ended, marks } = await written(run.adapter, lines, {
        log: docLog,
        overrides: { checkFirstDraw: 1 },
      });
      await core.checkItem({ item: { kind: "note", mindId } });
      expect((await ended())[0]?.outcome).toBe("landed");
      expect(drawnSizes).toEqual([3]);
      expect(await marks()).toEqual(lines.map((line) => [line, "supported"]));
    }

    // With 4 sentences (> 3), checkFirstDraw=1 draws 1 first, then the remaining 3.
    const fourSizes: number[] = [];
    const runFour = runner(async (agent, request) => {
      const mine = { drawn: [] as string[][], bytes: [] as number[] };
      const end = await judging(mine)(agent, request);
      fourSizes.push(...mine.drawn.map((batch) => batch.length));
      return end;
    });
    const fourLines = STATIONS.slice(0, 4);
    const four = await written(runFour.adapter, fourLines, { overrides: { checkFirstDraw: 1 } });
    await four.core.checkItem({ item: { kind: "note", mindId: four.mindId } });
    expect((await four.ended())[0]?.outcome).toBe("landed");
    expect(fourSizes).toEqual([1, 3]);
    expect(await four.marks()).toEqual(fourLines.map((line) => [line, "supported"]));
  }, 60_000);

  // protects=a recovery worker after worker 1 crashes without reporting draw 0 gets a full page rather than repeating the small first draw, and crashed tasks clear early checking marks immediately; fails_when=recovery repeats checkFirstDraw=1 or leaves stale checking marks
  it("gives a recovery worker a full page after worker 1 exits without reporting draw 0", async () => {
    let runSeq = 0;
    const drawSizesByRun: number[][] = [];
    const earlySnapshots: string[][] = [];

    const run = runner(async (agent, request) => {
      const seq = ++runSeq;
      const mindId = mindIdOf(request);
      if (seq === 1) {
        const first = await called(agent, "check_mind_yourself", { mindId });
        drawSizesByRun.push([first.given.sentences?.length ?? 0]);
        // Crash/exit without reporting draw 0.
        return { kind: "finished", reply: "" };
      }
      const mine = { drawn: [] as string[][], bytes: [] as number[] };
      const end = await judging(mine)(agent, request);
      drawSizesByRun.push(mine.drawn.map((batch) => batch.length));
      return end;
    });

    const lines = STATIONS.slice(0, 10);
    const { core, mindId, ended, marks } = await written(run.adapter, lines, {
      overrides: { checkFirstDraw: 1, checkFirstDrawFirstSessionOnly: true },
    });
    core.on("mindCheck.early", (ev) => {
      if (ev.mindId === mindId) {
        earlySnapshots.push(ev.sentences.map((s) => s.text ?? ""));
      }
    });

    await core.checkItem({ item: { kind: "note", mindId } });
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(await marks()).toEqual(lines.map((line) => [line, "supported"]));
    expect(drawSizesByRun[0]).toEqual([1]);
    // Recovery worker draws a full page (> 1), never repeating the 1-sentence first draw.
    expect(drawSizesByRun[1]?.[0]).toBeGreaterThan(1);
    // Early checking marks cleared on give-back (empty between worker 1 exit and worker 2 draw) and at end.
    expect(earlySnapshots.some((snap) => snap.length === 1)).toBe(true);
    expect(earlySnapshots.at(-1)).toEqual([]);
  }, 60_000);

  // protects=progress starts at 0/total before draw 0 arrives and increments right after marks land (before report_check returns), while mindCheck.early shows held sentences without writing checking marks to Yjs; fails_when=progress waits for draw 0 or next draw, or checking marks pollute Yjs
  it("reports 0/total on start, advances progress right after marks land, and emits early marks without Yjs writes", async () => {
    const startGate = gate();
    const draw0Seen = gate();
    const reportGate = gate();
    const earlyEvents: MindCheckEarly[] = [];
    const startedEvents: OwnAiCheckStarted[] = [];
    let progressAfterLandBeforeReturn: OwnAiCheckProgress | undefined;

    const lines = STATIONS.slice(0, 10);
    let coreRef: Awaited<ReturnType<typeof written>>["core"] | null = null;
    let clientRef: Awaited<ReturnType<typeof written>>["client"] | null = null;
    let mindIdRef = "";

    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      await startGate.shut;
      const first = await called(agent, "check_mind_yourself", { mindId });
      draw0Seen.open();
      await reportGate.shut;

      // Capture whether progress already incremented to done=1 before report_check resolves.
      let sawDone1DuringReport = false;
      const off = coreRef?.on("agents.ownCheckProgress", (ev) => {
        if (ev.mindId === mindId && ev.done >= 1 && !progressAfterLandBeforeReturn) {
          sawDone1DuringReport = true;
          progressAfterLandBeforeReturn = ev;
        }
      });
      let given = first.given;
      const firstReport = await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: supportedFrom(given),
      });
      off?.();
      expect(sawDone1DuringReport).toBe(true);

      given = firstReport.given;
      while ((given.sentences ?? []).length > 0 && given.task) {
        const rep = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: supportedFrom(given),
        });
        given = rep.given;
      }
      return { kind: "finished", reply: "" };
    });

    const env = await written(run.adapter, lines, { overrides: { checkFirstDraw: 1 } });
    coreRef = env.core;
    clientRef = env.client;
    mindIdRef = env.mindId;
    env.core.on("agents.ownCheckStarted", (ev) => startedEvents.push(ev));
    env.core.on("mindCheck.early", (ev) => {
      if (ev.mindId === mindIdRef) earlyEvents.push(ev);
    });
    const progressOnDraw0: OwnAiCheckProgress[] = [];
    const unsubPre = env.core.on("agents.ownCheckProgress", (ev) => {
      if (ev.mindId === mindIdRef) progressOnDraw0.push(ev);
    });

    const startRes = await env.core.checkItem({ item: { kind: "note", mindId: env.mindId } });
    expect(startRes).toEqual(
      expect.objectContaining({
        kind: "own-ai",
        start: expect.objectContaining({
          kind: "started",
          progress: { done: 0, total: lines.length },
        }),
      }),
    );
    expect(startedEvents[0]?.progress).toEqual({ done: 0, total: lines.length });
    expect((await env.core.listRunningChecks()).ownAi[0]?.progress).toEqual({
      done: 0,
      total: lines.length,
    });

    // Release draw 0 and verify agents.ownCheckProgress emits 0/total once, while mindCheck.early
    // holds sentence 1 (also hydrated via listRunningChecks) and Yjs still has 0 marks.
    startGate.open();
    await draw0Seen.shut;
    expect(progressOnDraw0).toEqual([
      expect.objectContaining({ mindId: env.mindId, done: 0, total: lines.length }),
    ]);
    unsubPre();
    expect(earlyEvents.at(-1)?.sentences).toHaveLength(1);
    expect(earlyEvents.at(-1)?.sentences[0]?.text).toBe(lines[0]);
    const midRun = await env.core.listRunningChecks();
    expect(midRun.ownAi[0]?.early?.mindId).toBe(env.mindId);
    expect(midRun.ownAi[0]?.early?.sentences.map((s) => s.text)).toEqual([lines[0]]);
    await clientRef.settled();
    expect(claimSpans(readMind(clientRef), null)).toHaveLength(0);

    reportGate.open();
    expect((await env.ended())[0]?.outcome).toBe("landed");
    expect(progressAfterLandBeforeReturn).toEqual(
      expect.objectContaining({ mindId: env.mindId, done: 1, total: lines.length }),
    );
    expect(earlyEvents.at(-1)?.sentences).toEqual([]);
  }, 60_000);

  // protects=editing before a held sentence shifts its checking mark with it, editing or deleting a held sentence drops its checking mark immediately, and Stop clears all checking marks; fails_when=a checking mark sits on wrong text after an edit or survives Stop
  it("moves checking marks with edits before a held sentence, drops them on edit/delete, and clears on Stop", async () => {
    const held = gate();
    const allowFinish = gate();
    const earlyEvents: MindCheckEarly[] = [];

    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      await called(agent, "check_mind_yourself", { mindId });
      held.open();
      await Promise.race([
        allowFinish.shut,
        new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve())),
      ]);
      return { kind: "finished", reply: "" };
    });

    const p0 = `${STATIONS[0]} ${STATIONS[1]}`;
    const p1 = STATIONS[2] ?? "";
    const p2 = STATIONS[3] ?? "";
    const env = await written(run.adapter, [p0, p1, p2], {
      overrides: { checkFirstDraw: 3 },
    });
    env.core.on("mindCheck.early", (ev) => {
      if (ev.mindId === env.mindId) earlyEvents.push(ev);
    });

    await env.core.checkItem({ item: { kind: "note", mindId: env.mindId } });
    await held.shut;

    const initial = earlyEvents.at(-1)?.sentences ?? [];
    expect(initial.map((s) => s.text)).toEqual([STATIONS[0], STATIONS[1], STATIONS[2]]);
    const secondInitialOffset = initial[1]?.from.offset ?? -1;
    const blockId0 = initial[0]?.from.blockId ?? "";
    const blockId1 = initial[2]?.from.blockId ?? "";

    // 1. Insert prefix text before sentence 2 inside block 0 -> sentence 2 shifts right, never sits on wrong text.
    const prefix = "Added opening words. ";
    writeMind(env.client, [
      {
        type: "paragraph",
        attrs: { id: blockId0 },
        content: [{ type: "text", text: `${prefix}${p0}` }],
      },
      { type: "paragraph", attrs: { id: blockId1 }, content: [{ type: "text", text: p1 }] },
      note(p2),
    ]);
    await env.client.settled();
    await expect
      .poll(() => earlyEvents.at(-1)?.sentences.find((s) => s.text === STATIONS[1])?.from.offset)
      .toBe(secondInitialOffset + prefix.length);

    // 2. Edit sentence 1's words and delete paragraph 1 (holding sentence 3) -> both vanish immediately while unchanged sentence 2 remains.
    writeMind(env.client, [
      {
        type: "paragraph",
        attrs: { id: blockId0 },
        content: [{ type: "text", text: `${prefix}Edited first sentence. ${STATIONS[1]}` }],
      },
      note(p2),
    ]);
    await env.client.settled();
    await expect
      .poll(() => earlyEvents.at(-1)?.sentences.map((s) => s.text))
      .toEqual([STATIONS[1]]);

    // 3. Stop clears all remaining checking marks.
    await env.core.stopItemCheck({ kind: "note", mindId: env.mindId });
    allowFinish.open();
    expect((await env.ended())[0]?.outcome).toBe("stopped");
    expect(earlyEvents.at(-1)?.sentences).toEqual([]);
  }, 60_000);

  // protects=two Notes checking at once keep checking marks and progress strictly scoped per Note so stopping Note A never clears Note B; fails_when=early marks or progress leak across Notes
  it("isolates checking marks and progress when two Notes check concurrently (EN and ZH)", async () => {
    const drewA = gate();
    const drewB = gate();
    const finishB = gate();
    let mindIdA = "";
    let mindIdB = "";

    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const first = await called(agent, "check_mind_yourself", { mindId });
      if (mindId === mindIdA) {
        drewA.open();
        await new Promise<void>((resolve) =>
          request.signal.addEventListener("abort", () => resolve()),
        );
        return { kind: "finished", reply: "" };
      }
      drewB.open();
      await finishB.shut;
      let given = first.given;
      while ((given.sentences ?? []).length > 0 && given.task) {
        const rep = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: supportedFrom(given),
        });
        given = rep.given;
      }
      return { kind: "finished", reply: "" };
    });

    const linesA = STATIONS.slice(0, 6);
    const linesB = ZH_LOG.slice(0, 6);
    const env = await written(run.adapter, linesA, {
      log: [...LOG.slice(0, 10), ...ZH_LOG.slice(0, 10)],
      overrides: { checkFirstDraw: 2 },
    });
    mindIdA = env.mindId;

    // Create Note B in the same Folder with Chinese sentences.
    const mindAInfo = (await env.core.listMinds()).find((m) => m.id === mindIdA);
    const folderId = mindAInfo?.folderId ?? null;
    expect(folderId).not.toBeNull();
    const mindB = await env.core.createMind({ title: "港口核查", folderId });
    mindIdB = mindB.id;
    const clientB = await connectToMind(env.core, mindIdB);
    writeMind(
      clientB,
      linesB.map((line) => note(line)),
    );
    await clientB.settled();

    const latestEarly = new Map<string, MindCheckEarly>();
    const endsByMind = new Map<string, OwnAiCheckEnd>();
    env.core.on("mindCheck.early", (ev) => latestEarly.set(ev.mindId, ev));
    env.core.on("agents.ownCheck", (end) => endsByMind.set(end.mindId, end));

    await env.core.checkItem({ item: { kind: "note", mindId: mindIdA } });
    await env.core.checkItem({ item: { kind: "note", mindId: mindIdB } });
    await Promise.all([drewA.shut, drewB.shut]);

    expect(latestEarly.get(mindIdA)?.sentences.map((s) => s.text)).toEqual(linesA.slice(0, 2));
    expect(latestEarly.get(mindIdB)?.sentences.map((s) => s.text)).toEqual(linesB.slice(0, 2));

    // Stopping Note A clears ONLY Note A's checking marks; Note B's checking marks stay live.
    await env.core.stopItemCheck({ kind: "note", mindId: mindIdA });
    await expect.poll(() => endsByMind.get(mindIdA)?.outcome).toBe("stopped");
    expect(latestEarly.get(mindIdA)?.sentences).toEqual([]);
    expect(latestEarly.get(mindIdB)?.sentences.map((s) => s.text)).toEqual(linesB.slice(0, 2));

    // Finishing Note B lands all Chinese marks and clears Note B's checking marks.
    finishB.open();
    await expect.poll(() => endsByMind.get(mindIdB)?.outcome, { timeout: 30_000 }).toBe("landed");
    expect(latestEarly.get(mindIdB)?.sentences).toEqual([]);
    await clientB.settled();
    expect(
      claimSpans(readMind(clientB), null).map((span) => [span.sentence.text, span.check.state]),
    ).toEqual(linesB.map((line) => [line, "supported"]));
  }, 60_000);

  // protects=a new file Check reports 0/N immediately in checkItem/ownCheckStarted/listRunningChecks AND still emits 0/N on agents.ownCheckProgress when the first check_mind_yourself completes after checkItem returns targetId, without duplicating on report_check return (#4036, #4374); fails_when=post-start ownCheckProgress listeners keyed by targetId miss 0/N or receive duplicate done/total events
  it("reports 0/N at start and on first draw for a new file Check without duplicating report_check progress", async () => {
    const firstDrawGate = gate();
    const afterFirstDraw = gate();
    let targetId = "";
    const progressByTarget: { done: number; total: number }[] = [];
    const startedEvents: OwnAiCheckStarted[] = [];
    let progressAfterDraw0: { done: number; total: number } | undefined;

    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      await firstDrawGate.shut;
      const first = await called(agent, "check_mind_yourself", { mindId });
      progressAfterDraw0 = progressByTarget.at(-1);
      afterFirstDraw.open();

      let given = first.given;
      while ((given.sentences ?? []).length > 0 && given.task) {
        const rep = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: supportedFrom(given),
        });
        given = rep.given;
      }
      return { kind: "finished", reply: "" };
    });

    const env = await written(run.adapter, STATIONS.slice(0, 1), { log: LOG.slice(0, 6) });
    const folderId = (await env.core.listMinds()).find((m) => m.id === env.mindId)?.folderId;
    if (!folderId) throw new Error("Expected folder for test Note.");
    const sources = await createSourceFolder();
    const fileLines = STATIONS.slice(0, 4);
    const filePath = await writeSourceFile(sources, "Harbour-Brief.md", fileLines.join("\n\n"));
    const [fileDoc] = await addAndProcess(env.core, [filePath]);
    if (!fileDoc) throw new Error("Expected file Document to process.");
    await env.core.assignDocumentGroup(fileDoc.id, folderId);

    env.core.on("agents.ownCheckStarted", (ev) => startedEvents.push(ev));
    env.core.on("agents.ownCheckProgress", (ev) => {
      if (ev.mindId === targetId) progressByTarget.push({ done: ev.done, total: ev.total });
    });
    const fileEnded = new Promise<OwnAiCheckEnd>((resolve) => {
      const off = env.core.on("agents.ownCheck", (ev) => {
        if (ev.mindId === targetId) {
          off();
          resolve(ev);
        }
      });
    });

    const started = await env.core.checkItem({
      item: { kind: "file", documentId: fileDoc.id, contentHash: fileDoc.contentHash },
    });
    expect(started).toEqual(
      expect.objectContaining({
        kind: "own-ai",
        start: expect.objectContaining({
          kind: "started",
          progress: { done: 0, total: 4 },
        }),
      }),
    );
    if (started.kind !== "own-ai") throw new Error("Expected own-ai start for file.");
    targetId = started.targetId;
    expect(startedEvents.find((ev) => ev.mindId === targetId)?.progress).toEqual({
      done: 0,
      total: 4,
    });
    expect(
      (await env.core.listRunningChecks()).ownAi.find((ev) => ev.mindId === targetId)?.progress,
    ).toEqual({ done: 0, total: 4 });

    firstDrawGate.open();
    await afterFirstDraw.shut;
    expect(progressAfterDraw0).toEqual({ done: 0, total: 4 });

    expect((await fileEnded).outcome).toBe("landed");
    expect(progressByTarget).toEqual([
      { done: 0, total: 4 },
      { done: 3, total: 4 },
      { done: 4, total: 4 },
    ]);
  }, 60_000);
});
