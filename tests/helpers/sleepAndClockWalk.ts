import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Core, CoreAdapters } from "../../src/core";
import { ALL_SHARED_ID, type CalendarEvent, RECENTLY_DELETED_DAYS } from "../../src/core/api";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import type { LibraryCopiesAdapter, LibraryCopy } from "../../src/core/libraryCopies";
import {
  comingUpRows,
  comingUpSpan,
  rowTime,
  whenLine,
} from "../../src/renderer/src/calendarWords";
import { dayOf, timeAgo } from "../../src/renderer/src/dates";
import { daysLeft, whenDeleted } from "../../src/renderer/src/deletedItems";
import {
  dayZoneKey,
  formatDateTime,
  formatLongDay,
  formatShortDate,
  formatTime,
} from "../../src/shared/dates";
import { translate } from "../../src/shared/i18n";
import { agentsAdapter, connectLegacyAgent } from "./agents";
import { checkGenerate, checkReply } from "./checks";
import { createTempDataFolder, manualClock, NO_MODEL_FILES, startCore } from "./core";
import { waitForProcessing, writeSourceFile } from "./documents";
import { connectToMind } from "./mindClient";
import { writeMind } from "./minds";
import { scriptedModel } from "./models";
import { docxOf } from "./office";
import { buildPdf } from "./pdf";
import { gradientPng } from "./png";

/** Real time: a busy machine needs over 300 ms to reach the model call and answer after waking. */
const CLAIM_TIME_LIMIT_MS = 1_500;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const EXPECTED_SLEEP_WALK_SCENARIOS = 10;

export interface WalkReport {
  seed: number;
  sleepMinutes: number;
  scenarios: string[];
  faults: string[];
}

const say =
  (lang: "en" | "zh-CN") =>
  (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(lang, key, params);

/**
 * Exercises sleep/wake (10 min & 9 h), offline-then-online recovery, AI exit during sleep,
 * ask card + queued turn, Note & file checks, PDF/OCR/Word ingest, Linked folder edits during
 * sleep, Library copies + clock-back-1-day + clock-right-again, export, MCP connection, midnight
 * year-end (EN & zh-CN), London <-> Shanghai timezone switches, and DST transitions.
 */
export async function runSleepAndClockSeed(seed: number): Promise<WalkReport> {
  const rng = mulberry32(seed * 7919 + 17);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)] as T;
  const sleepMinutes = pick([10, 540]); // 10 minutes or 9 hours
  const sleepMs = sleepMinutes * MINUTE;
  const faults: string[] = [];
  const scenarios: string[] = [];

  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const linkedDir = await mkdtemp(join(tmpdir(), `im-sleep-linked-${seed}-`));
  const clock = manualClock("2026-12-31T23:50:00.000Z");

  // Fake LibraryCopyStore tracking copies and timestamps on our manual clock.
  const copies: LibraryCopy[] = [];
  let copyOutcome: "made" | "failed" = "made";
  let copyTries = 0;
  const copyAdapter: LibraryCopiesAdapter = {
    quietMs: 12,
    store: {
      list: async () => [...copies],
      async make() {
        copyTries += 1;
        if (copyOutcome === "made") {
          const madeAt = clock.now().toISOString();
          copies.unshift({
            id: `copy-${copyTries}-${madeAt}`,
            madeAt,
            bytes: 4096,
            beforeUpdate: false,
          });
          copies.sort((a, b) => b.madeAt.localeCompare(a.madeAt));
        }
        return copyOutcome;
      },
      remove: async (ids) => {
        for (let i = copies.length - 1; i >= 0; i--) {
          const c = copies[i];
          if (c && ids.includes(c.id)) copies.splice(i, 1);
        }
      },
      newestGood: async () => copies[0] ?? null,
      changedAt: async () => "2020-01-01T00:00:00.000Z",
    },
  };

  // Controllable OwnAiRunner supporting writing across sleep, ask card across sleep,
  // queued follow-up turns, and program exit during sleep.
  type RunMode = "write-across-sleep" | "ask-across-sleep" | "exit-during-sleep" | "quick";
  let nextMode: RunMode = "write-across-sleep";
  const runGate: { release: (() => void) | null } = { release: null };
  let startedRuns = 0;
  const sentRequests: string[] = [];

  const isOnline = true;
  const ownAi: NonNullable<CoreAdapters["ownAi"]> = {
    installed: async (client) => client === "claude-code",
    online: () => isOnline,
    choosesModes: () => false,
    status: async () => ({ kind: "ready" }),
    async run(input) {
      const mode = nextMode;
      startedRuns += 1;
      sentRequests.push(input.prompt);
      input.progress?.({ kind: "thinking" });
      if (mode === "write-across-sleep") {
        await new Promise<void>((resolve) => {
          runGate.release = resolve;
          input.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        if (input.signal.aborted) return { kind: "failed", reason: "other", detail: "stopped" };
        return { kind: "finished", reply: `Landed after ${sleepMinutes}m sleep (seed ${seed}).` };
      }
      if (mode === "ask-across-sleep") {
        const answer = await input.own?.ask(
          {
            step: null,
            action: { kind: "command", value: `echo sleep-${seed}` },
            suggested: [],
          },
          input.signal,
        );
        if (input.signal.aborted) return { kind: "failed", reason: "other", detail: "stopped" };
        return { kind: "finished", reply: `Ask answered: ${answer ?? "none"}` };
      }
      if (mode === "exit-during-sleep") {
        await new Promise<void>((resolve) => {
          runGate.release = resolve;
          input.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "failed", reason: "other", detail: "AI program exited during sleep" };
      }
      return { kind: "finished", reply: `Quick reply ${startedRuns}` };
    },
    purge: async () => true,
  };
  void isOnline;

  // Controllable scripted model for built-in Note & file checks (supports pause across sleep
  // AND offline failure -> recovery 20s later).
  const checkGate: { release: (() => void) | null } = { release: null };
  let pauseNextCheck = false;
  let failCheckOfflineOnce = false;
  const claimSentence = `Seed ${seed} harbour capacity is 412 vessels.`;
  const plans = {
    [claimSentence]: { verdict: "supported" as const, quote: claimSentence },
  };
  const chatModel = scriptedModel(
    (call) => {
      if (failCheckOfflineOnce) {
        failCheckOfflineOnce = false;
        return { error: { status: 503, message: "Network offline on wake" } };
      }
      const reply = checkReply(call, plans);
      if (pauseNextCheck && typeof reply === "object" && "text" in reply) {
        pauseNextCheck = false;
        const wait = new Promise<void>((resolve) => {
          checkGate.release = resolve;
        });
        return { ...reply, pause: { after: 0, until: wait } };
      }
      return reply;
    },
    { generate: checkGenerate(plans) },
  );

  const ocrPhrase = `Beacon OCR ${seed} logged 412 vessels`;
  const adapters: Partial<CoreAdapters> = {
    now: clock.now,
    libraryCopies: copyAdapter,
    ownAi,
    createChatModel: () => chatModel,
    textRecognizer: createFakeTextRecognizer({ script: { pages: { 1: { lines: [ocrPhrase] } } } }),
    textRecognitionModelSource: NO_MODEL_FILES,
    contradictionWatch: { delayMs: 60_000, claimTimeLimitMs: CLAIM_TIME_LIMIT_MS },
    agents: { ...(await agentsAdapter(dataDir)), openLink: async () => {} },
  };

  const core: Core = startCore(dataDir, adapters);
  const turnEvents: {
    mindId: string;
    state: string;
    turnId: string;
    questions?: { id: string }[];
  }[] = [];
  const offTurn = core.on("agents.noteTurn", (ev) => {
    turnEvents.push({
      mindId: ev.mindId,
      state: ev.state,
      turnId: ev.turnId,
      ...(ev.questions && { questions: ev.questions.map((q) => ({ id: q.id })) }),
    });
  });
  let wakeEvents = 0;
  const offAwake = core.on("system.awake", () => {
    wakeEvents += 1;
  });

  const realPerf = performance.now.bind(performance);
  let perfOffset = 0;
  performance.now = () => realPerf() + perfOffset;

  const imitateSleep = async (ms: number, whileAsleep?: () => Promise<void> | void) => {
    const beforeWake = wakeEvents;
    core.systemSleeping();
    clock.advance(ms);
    perfOffset += ms;
    if (whileAsleep) await whileAsleep();
    core.systemAwake();
    if (wakeEvents !== beforeWake + 1) {
      faults.push(`seed ${seed}: system.awake did not emit on wake`);
    }
  };

  let mcpAgent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;

  try {
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    await core.setAgentsEnabled(true);

    const { pairing: ownPairing } = await core.connectAgent({
      name: "WalkOwnAi",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    await core.allowDataFlow("hosted-agents", `agent:${ownPairing.id}`);
    const { pairing: mcpPairing, launch: mcpLaunch } = await core.connectAgent({
      name: "WalkMcpAi",
      client: "cursor",
      folderIds: [ALL_SHARED_ID],
      propose: false,
    });

    // Seed initial linked folder + source docs (PDF, Word, OCR PNG, MD)
    await writeFile(join(linkedDir, "Initial.md"), `# Initial ${seed}\n\n${claimSentence}\n`);
    const linked = await core.addLinkedFolder(linkedDir);
    await core.reconcileDocuments();

    const pdfPath = await writeSourceFile(
      sources,
      `Report-${seed}.pdf`,
      buildPdf([{ lines: [claimSentence] }]),
    );
    const docxPath = await writeSourceFile(
      sources,
      `Memo-${seed}.docx`,
      docxOf([{ text: claimSentence }]),
    );
    const pngPath = await writeSourceFile(sources, `Scan-${seed}.png`, gradientPng(40, seed % 200));

    // Scenario 1: Ingest PDF + Word + OCR PNG across sleep -> all reach ready!
    scenarios.push("ingest-across-sleep");
    const added = await core.addDocuments([pdfPath, docxPath, pngPath]);
    await imitateSleep(sleepMs);
    const processed = await waitForProcessing(
      core,
      added.documents.map((d) => d.id),
    );
    for (const live of processed) {
      if (live.status !== "ready") {
        faults.push(`seed ${seed}: doc ${live.name} status=${live.status} after sleep`);
      }
    }

    // Scenario 2: Linked folder files added/edited/removed during sleep -> reconciled on wake!
    scenarios.push("linked-folder-during-sleep");
    const addedLinkedPath = join(linkedDir, `Added-${seed}.md`);
    await imitateSleep(sleepMs, async () => {
      await writeFile(addedLinkedPath, `# Added during sleep ${seed}\n\n412 boats.\n`);
      await writeFile(join(linkedDir, "Initial.md"), `# Updated ${seed}\n\n${claimSentence}\n`);
    });
    const deadlineLinked = Date.now() + 5_000;
    while (Date.now() < deadlineLinked) {
      const docs = await core.listDocuments();
      if (docs.some((d) => d.name.includes(`Added-${seed}`))) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    const afterWakeDocs = await core.listDocuments();
    if (!afterWakeDocs.some((d) => d.name.includes(`Added-${seed}`))) {
      faults.push(`seed ${seed}: Linked folder file added during sleep not picked up on wake`);
    }
    // Remove added file during next sleep
    await imitateSleep(10 * MINUTE, async () => {
      await unlink(addedLinkedPath);
    });
    await core.reconcileDocuments();
    void linked;

    // Scenario 3: Note conversation writing + queued (held) message across sleep -> lands once!
    const note = await core.createMind({ title: `Sleep Note ${seed}` });
    const mindClient = await connectToMind(core, note.id);
    writeMind(mindClient, [
      { type: "paragraph", content: [{ type: "text", text: claimSentence }] },
    ]);

    nextMode = "write-across-sleep";
    const beforeSent = sentRequests.length;
    const t1 = await core.askInNote({
      mindId: note.id,
      pairingId: ownPairing.id,
      conversationId: null,
      words: `First sleep ask ${seed}`,
    });
    if (t1.kind !== "started" && t1.kind !== "sent") {
      faults.push(`seed ${seed}: t1 did not start: ${t1.kind}`);
    } else {
      // Wait until the first runner has actually entered run() before changing nextMode or queueing t2.
      const waitRun1 = Date.now() + 3_000;
      while (Date.now() < waitRun1 && runGate.release === null) {
        await new Promise((r) => setTimeout(r, 10));
      }
      if (runGate.release === null) {
        faults.push(`seed ${seed}: t1 never entered write-across-sleep runner`);
      } else {
        // Queue a second message while t1 is writing
        nextMode = "quick";
        const t2 = await core.askInNote({
          mindId: note.id,
          pairingId: ownPairing.id,
          conversationId: t1.conversationId,
          words: `Queued sleep ask ${seed}`,
        });
        if (t2.kind !== "sent" && t2.kind !== "started") {
          faults.push(`seed ${seed}: queued t2 failed: ${t2.kind}`);
        } else {
          scenarios.push("conversation-write-and-queue-across-sleep");
        }
        await imitateSleep(sleepMs);
        runGate.release();
        runGate.release = null;

        const waitEnd = Date.now() + 5_000;
        while (Date.now() < waitEnd) {
          const turns = await core.noteTurnsForMind(note.id);
          if (turns.length >= 2 && turns.every((t) => t.outcome === "landed")) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        const turns = await core.noteTurnsForMind(note.id);
        if (turns.length !== 2 || !turns.every((t) => t.outcome === "landed")) {
          faults.push(
            `seed ${seed}: turns after sleep=${JSON.stringify(turns.map((t) => t.outcome))}`,
          );
        }
        // Exactly 2 requests sent (no duplicate sends!)
        if (sentRequests.length - beforeSent !== 2) {
          faults.push(
            `seed ${seed}: expected 2 AI requests, saw ${sentRequests.length - beforeSent}`,
          );
        }
      }
    }

    // Scenario 4: Ask card waiting for User's yes across 10m/9h sleep -> answerable after wake!
    nextMode = "ask-across-sleep";
    const askNote = await core.createMind({ title: `Ask Card Note ${seed}` });
    const askStart = await core.askInNote({
      mindId: askNote.id,
      pairingId: ownPairing.id,
      conversationId: null,
      words: `Run tool ${seed}`,
    });
    if (askStart.kind !== "started" && askStart.kind !== "sent") {
      faults.push(`seed ${seed}: ask-card start failed: ${askStart.kind}`);
    } else {
      let questionId: string | null = null;
      const qWait = Date.now() + 3_000;
      while (Date.now() < qWait && !questionId) {
        const found = [...turnEvents]
          .reverse()
          .find((e) => e.mindId === askNote.id && (e.questions?.length ?? 0) > 0);
        questionId = found?.questions?.[0]?.id ?? null;
        if (!questionId) await new Promise((r) => setTimeout(r, 15));
      }
      if (!questionId) {
        faults.push(`seed ${seed}: ask card never appeared`);
      } else {
        scenarios.push("ask-card-across-sleep");
        await imitateSleep(sleepMs);
        await core.answerInNote(askStart.conversationId, questionId, "once");
        const w = Date.now() + 3_000;
        while (Date.now() < w) {
          const turns = await core.noteTurnsForMind(askNote.id);
          if (turns[0]?.outcome === "landed") break;
          await new Promise((r) => setTimeout(r, 20));
        }
        const turns = await core.noteTurnsForMind(askNote.id);
        if (turns[0]?.outcome !== "landed") {
          faults.push(`seed ${seed}: ask-card turn outcome=${turns[0]?.outcome}`);
        }
      }
    }

    // Scenario 5: AI program ended during sleep -> never stuck working!
    nextMode = "exit-during-sleep";
    const exitNote = await core.createMind({ title: `Exit Note ${seed}` });
    const exitStart = await core.askInNote({
      mindId: exitNote.id,
      pairingId: ownPairing.id,
      conversationId: null,
      words: `Exit mid-sleep ${seed}`,
    });
    if (exitStart.kind !== "started" && exitStart.kind !== "sent") {
      faults.push(`seed ${seed}: exit-during-sleep start failed: ${exitStart.kind}`);
    } else {
      const waitRunExit = Date.now() + 3_000;
      while (Date.now() < waitRunExit && runGate.release === null) {
        await new Promise((r) => setTimeout(r, 10));
      }
      if (runGate.release === null) {
        faults.push(`seed ${seed}: exit-during-sleep never entered runner`);
      } else {
        scenarios.push("ai-exited-during-sleep");
        await imitateSleep(10 * MINUTE, () => {
          runGate.release?.();
          runGate.release = null;
        });
        const w = Date.now() + 3_000;
        while (Date.now() < w) {
          const turns = await core.noteTurnsForMind(exitNote.id);
          if (turns[0] && turns[0].outcome !== "working") break;
          await new Promise((r) => setTimeout(r, 20));
        }
        const turns = await core.noteTurnsForMind(exitNote.id);
        if (turns.length === 0) {
          faults.push(`seed ${seed}: exit-during-sleep left no ended turn`);
        } else if (turns[0]?.outcome === "working") {
          faults.push(`seed ${seed}: turn stuck working after AI program exited during sleep`);
        }
        const running = await core.noteRunningTurns();
        if (running.some((r) => r.mindId === exitNote.id)) {
          faults.push(`seed ${seed}: noteRunningTurns still lists exited turn`);
        }
      }
    }

    // Scenario 6: Built-in Check across sleep longer than claimTimeLimitMs + offline->online recovery!
    pauseNextCheck = true;
    const claimPromise = core.checkClaim({ claim: claimSentence });
    const waitCheckHold = Date.now() + 3_000;
    while (Date.now() < waitCheckHold && checkGate.release === null) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (checkGate.release === null) {
      faults.push(`seed ${seed}: built-in check never reached model call before sleep`);
    } else {
      scenarios.push("builtin-check-sleep-and-offline");
    }
    core.systemSleeping();
    await new Promise((r) => setTimeout(r, CLAIM_TIME_LIMIT_MS + 60));
    clock.advance(sleepMs);
    perfOffset += sleepMs;
    core.systemAwake();
    checkGate.release?.();
    checkGate.release = null;
    const claimResult = await claimPromise;
    if (claimResult.verdict !== "supported") {
      faults.push(`seed ${seed}: built-in check across sleep got verdict=${claimResult.verdict}`);
    }

    // Wake without network -> fails cleanly (not stuck) -> network returns -> succeeds!
    failCheckOfflineOnce = true;
    const offlineCheck = await core.checkClaim({ claim: claimSentence });
    if (offlineCheck.verdict !== "not-checked") {
      faults.push(`seed ${seed}: offline check unexpected verdict=${offlineCheck.verdict}`);
    }
    clock.advance(20_000);
    const recoveredCheck = await core.checkClaim({ claim: claimSentence });
    if (recoveredCheck.verdict !== "supported") {
      faults.push(`seed ${seed}: check after network return got ${recoveredCheck.verdict}`);
    }

    // Scenario 7: Outside-AI askedCheck + MCP connection across 9-hour sleep!
    scenarios.push("outside-ai-check-and-mcp-across-sleep");
    const askedEnded: string[] = [];
    const offAskedEnd = core.on("agents.askedCheckEnded", (e) =>
      askedEnded.push(e.reason ?? "done"),
    );
    await core.askAgent({
      pairingId: mcpPairing.id,
      mindId: note.id,
      ask: { kind: "check" },
    });
    mcpAgent = await connectLegacyAgent(mcpLaunch);
    await imitateSleep(9 * HOUR);
    if (askedEnded.length > 0) {
      faults.push(`seed ${seed}: askedCheck expired during 9h sleep: ${askedEnded.join(",")}`);
    }
    const mcpCheck = (await mcpAgent.callTool({
      name: "check_mind_yourself",
      arguments: { mindId: note.id },
    })) as { isError?: boolean };
    if (mcpCheck.isError) {
      faults.push(`seed ${seed}: MCP check_mind_yourself refused after 9h sleep`);
    }
    offAskedEnd();
    await mcpAgent.close();
    mcpAgent = null;

    // Scenario 8: Export across sleep/wake produces valid docx bytes!
    scenarios.push("export-across-sleep");
    await imitateSleep(10 * MINUTE);
    const exported = await core.exportMind(note.id, { format: "docx" });
    if (exported.data.byteLength < 100 || exported.data[0] !== 0x50 || exported.data[1] !== 0x4b) {
      faults.push(
        `seed ${seed}: docx export after sleep invalid (${exported.data.byteLength} bytes)`,
      );
    }

    // Scenario 9: Clock set back by 1 day, then right again:
    // nothing deleted early or twice, newest is still newest, automatic copy still made!
    scenarios.push("clock-back-and-right-again");
    // Let initial copy succeed
    const triesBefore = copyTries;
    await core.createMind({ title: `BeforeBack ${seed}` });
    clock.advance(25 * HOUR);
    const waitCopy1 = Date.now() + 2_000;
    while (Date.now() < waitCopy1 && copyTries === triesBefore) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const copiesBeforeBack = copies.length;

    // Force a failure, delete a Note, then set clock BACK by 1 day
    copyOutcome = "failed";
    await core.createMind({ title: `WriteBeforeFail ${seed}` });
    clock.advance(25 * HOUR);
    const failMark = copyTries;
    const waitFail = Date.now() + 2_000;
    while (Date.now() < waitFail && copyTries === failMark) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const triesAfterFail = copyTries;
    const deletedNote = await core.createMind({ title: `Deleted ${seed}` });
    await core.deleteMind(deletedNote.id);
    clock.advance(-DAY);
    await new Promise((r) => setTimeout(r, 40));

    // Check daysLeft while clock is back: never > RECENTLY_DELETED_DAYS!
    const deletedList = await core.listDeleted();
    const delRow = deletedList.find((d) => d.id === deletedNote.id);
    if (!delRow) {
      faults.push(`seed ${seed}: recently deleted note disappeared when clock went back`);
    } else if (daysLeft(delRow, clock.now()) > RECENTLY_DELETED_DAYS) {
      faults.push(
        `seed ${seed}: daysLeft=${daysLeft(delRow, clock.now())} > ${RECENTLY_DELETED_DAYS}`,
      );
    }

    // Set clock RIGHT again (+24h + 2h) and allow copy to succeed
    copyOutcome = "made";
    clock.advance(DAY + 2 * HOUR);
    core.systemAwake();
    const newestNote = await core.createMind({ title: `NewestAfterRight ${seed}` });
    const waitCopyAfter = Date.now() + 2_000;
    while (Date.now() < waitCopyAfter && copyTries <= triesAfterFail) {
      await new Promise((r) => setTimeout(r, 15));
    }
    if (copyTries <= triesAfterFail || copies.length === 0) {
      faults.push(`seed ${seed}: automatic copy was not made after clock returned right`);
    }
    if (copiesBeforeBack > 0 && copies.length === 0) {
      faults.push(`seed ${seed}: copies vanished on clock-back/right`);
    }
    const mindsNow = await core.listMinds();
    if (mindsNow[0]?.id !== newestNote.id) {
      faults.push(
        `seed ${seed}: newest mind after clock right is ${mindsNow[0]?.title}, not ${newestNote.title}`,
      );
    }
    const deletedAfterRight = await core.listDeleted();
    if (!deletedAfterRight.some((d) => d.id === deletedNote.id)) {
      faults.push(`seed ${seed}: recently deleted note was purged early on clock-back/right`);
    }

    // Scenario 10: Midnight year-end (31 Dec -> 1 Jan), London <-> Shanghai, and DST transitions!
    scenarios.push("midnight-yearend-tz-dst");
    const savedTz = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      const jan01 = new Date("2027-01-01T09:00:00Z");
      const sent = new Date("2026-12-31T22:00:00Z");
      for (const lang of ["en", "zh-CN"] as const) {
        if (
          formatLongDay(jan01, lang, { now: jan01 }) !==
          (lang === "en" ? "Friday 1 January" : "1月1日 星期五")
        ) {
          faults.push(`seed ${seed}: year-end formatLongDay wrong for ${lang}`);
        }
        if (
          formatDateTime(sent, lang, { now: jan01, twelveHour: false }) !==
          (lang === "en" ? "31 Dec 2026, 22:00" : "2026年12月31日 22:00")
        ) {
          faults.push(`seed ${seed}: year-end formatDateTime wrong for ${lang}`);
        }
        if (dayOf(sent, jan01, lang, say(lang)) !== (lang === "en" ? "Yesterday" : "昨天")) {
          faults.push(`seed ${seed}: year-end dayOf wrong for ${lang}`);
        }
        if (timeAgo(sent, jan01, lang, say(lang)) !== (lang === "en" ? "yesterday" : "昨天")) {
          faults.push(`seed ${seed}: year-end timeAgo wrong for ${lang}`);
        }
        if (
          whenDeleted({ deletedAt: sent.toISOString() }, jan01, lang, say(lang)) !==
          (lang === "en" ? "Yesterday" : "昨天")
        ) {
          faults.push(`seed ${seed}: year-end whenDeleted wrong for ${lang}`);
        }
        if (
          formatShortDate("2026-12-30T15:00:00Z", lang, { now: jan01 }) !==
          (lang === "en" ? "30 Dec 2026" : "2026年12月30日")
        ) {
          faults.push(`seed ${seed}: year-end formatShortDate wrong for ${lang}`);
        }
      }

      // London <-> Shanghai + Coming up span & meeting rowTime
      const evUtc = "2026-10-14T22:00:00Z";
      const calEvent: CalendarEvent = {
        id: `ev-${seed}`,
        title: `Standup ${seed}`,
        startsAt: "2026-10-15T01:00:00Z",
        endsAt: "2026-10-15T01:30:00Z",
        attendees: [],
        joinUrl: null,
        service: "google",
        mindId: null,
      };
      process.env.TZ = "Europe/London";
      const londonNow = new Date(evUtc);
      const londonKey = dayZoneKey(londonNow);
      const londonRow = rowTime(calEvent, londonNow, "en", say("en"), { twelveHour: false });
      const londonSpan = comingUpSpan(londonNow);
      process.env.TZ = "Asia/Shanghai";
      const shanghaiKey = dayZoneKey(londonNow);
      const shanghaiRow = rowTime(calEvent, londonNow, "zh-CN", say("zh-CN"), {
        twelveHour: false,
      });
      const shanghaiSpan = comingUpSpan(londonNow);
      if (londonKey === shanghaiKey) {
        faults.push(`seed ${seed}: dayZoneKey did not change from London to Shanghai`);
      }
      if (!londonRow.startsWith("Tomorrow") || shanghaiRow !== "09:00") {
        faults.push(
          `seed ${seed}: TZ rowTime mismatch london=${londonRow} shanghai=${shanghaiRow}`,
        );
      }
      if (londonSpan.to === shanghaiSpan.to) {
        faults.push(`seed ${seed}: comingUpSpan did not shift with timezone`);
      }
      if (comingUpRows([calEvent], londonNow).length !== 1) {
        faults.push(`seed ${seed}: comingUpRows dropped meeting across TZ`);
      }
      if (formatTime(calEvent.startsAt, "en", { twelveHour: false }) !== "09:00") {
        faults.push(`seed ${seed}: Shanghai meeting time wrong`);
      }
      process.env.TZ = "Europe/London";
      if (formatTime(calEvent.startsAt, "en", { twelveHour: false }) !== "02:00") {
        faults.push(`seed ${seed}: London meeting time wrong after switching back`);
      }

      // DST spring-forward (2026-03-29) & fall-back (2026-10-25) in Europe/London
      const springBefore = new Date("2026-03-28T23:30:00Z");
      const springAfter = new Date("2026-03-29T22:30:00Z");
      if (dayOf(springBefore, springAfter, "en", say("en")) !== "Yesterday") {
        faults.push(`seed ${seed}: DST spring-forward dayOf wrong`);
      }
      const fallBefore = new Date("2026-10-24T22:30:00Z");
      const fallAfter = new Date("2026-10-25T23:30:00Z");
      if (dayOf(fallBefore, fallAfter, "en", say("en")) !== "Yesterday") {
        faults.push(`seed ${seed}: DST fall-back dayOf wrong`);
      }
      const dstWhen = whenLine(
        { startsAt: "2026-03-29T09:00:00Z", endsAt: "2026-03-29T09:30:00Z", attendees: [] },
        springAfter,
        "en",
        say("en"),
        { twelveHour: false },
      );
      if (!dstWhen.includes("10:00")) {
        faults.push(`seed ${seed}: DST spring-forward meeting time wrong: ${dstWhen}`);
      }
    } finally {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
    }

    return { seed, sleepMinutes, scenarios, faults };
  } finally {
    performance.now = realPerf;
    offTurn();
    offAwake();
    await mcpAgent?.close().catch(() => {});
    await core.close();
    await rm(linkedDir, { recursive: true, force: true }).catch(() => {});
  }
}
