/**
 * Follow-ups from #4454 (#822):
 * 1. Stored Fix and composed requests keep their own structured data across Not sent, held,
 *    running (app-closed), Discard+Undo, and app restarts, so resending goes through the Fix or
 *    composed path instead of the 20,000 typed limit.
 * 2. When a held or carried request (Fix, composed, or typed) no longer fits its program when its
 *    turn comes (e.g. checking switched on meanwhile), only that request becomes Not sent with a
 *    plain problem line and its words/data intact, and the next request starts.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { Logger, OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import { formatAcpFirstPrompt } from "../../src/core/agents/acpFirstPrompt";
import {
  ALL_SHARED_ID,
  type AskedSentence,
  type NoteTurn,
  type NoteTurnEvent,
  type NoteTurnProblem,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import { fixRequestWords } from "../../src/shared/fixRequest";
import { translate } from "../../src/shared/i18n";
import { MAX_NOTE_ASK_CHARS } from "../../src/shared/noteAsk";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { createFixQuoteDocument, writeFixQuoteMarks } from "../helpers/fixQuoteMarks";

const utf8 = new TextEncoder();

function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, open: () => resolve() };
}

function makeQuote300(index: number, language: "en" | "zh-CN"): string {
  const prefix =
    language === "en"
      ? `Quote #${index + 1} [Q-${index + 1}]: `
      : `引文第${index + 1}条[Q-${index + 1}]：`;
  const fill =
    language === "en"
      ? "audited consolidated revenue and operating margin schedule "
      : "经审计合并营业收入及营业利润率附表明细数据记录";
  const body = fill.repeat(Math.ceil(300 / fill.length));
  const full = `${prefix}${body}`;
  return `${full.slice(0, 294)}END${String(index + 1).padStart(3, "0")}`;
}

function makeFlaggedSentences(count: number, language: "en" | "zh-CN"): AskedSentence[] {
  return Array.from({ length: count }, (_, index) => {
    const quote = makeQuote300(index, language);
    return language === "en"
      ? {
          sentence: `Sentence ${index + 1} reports consolidated quarterly revenue of $${120 + index}.4 million across regional subsidiaries [S-${index + 1}].`,
          verdict: index % 2 === 0 ? "contradicted" : "overstated",
          checkId: `check-${index + 1}`,
          quote,
        }
      : {
          sentence: `第 ${index + 1} 句称合并季度营业收入为 ${120 + index}.4 亿元且各地区子公司毛利率同比提升 [S-${index + 1}]。`,
          verdict: index % 2 === 0 ? "contradicted" : "overstated",
          checkId: `check-zh-${index + 1}`,
          quote,
        };
  });
}

function makeRunner(opts: {
  prompts: string[];
  fullBytes?: number[];
  status?: () => Promise<{ kind: "ready" } | { kind: "signed-out" }>;
  onRun?: (request: Parameters<OwnAiRunner["run"]>[0]) => Promise<{
    kind: "finished";
    reply: string;
  }>;
}): OwnAiRunner {
  return {
    installed: async () => true,
    status: opts.status ?? (async () => ({ kind: "ready" })),
    choosesModes: (client: string) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      opts.prompts.push(request.prompt);
      if (opts.fullBytes) {
        opts.fullBytes.push(
          utf8.encode(formatAcpFirstPrompt(request.instructions, request.prompt)).length,
        );
      }
      request.started?.();
      if (opts.onRun) return opts.onRun(request);
      return { kind: "finished", reply: "Done." };
    },
  };
}

function openTestCore(dataDir: string, ownAi: OwnAiRunner, log?: Logger): Core {
  return startCore(dataDir, {
    ownAi,
    ...(log && { log }),
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [] },
      version: "0.0.0-test",
    },
  });
}

async function setupCore(
  client: "claude-code" | "antigravity",
  runnerOpts?: {
    status?: () => Promise<{ kind: "ready" } | { kind: "signed-out" }>;
    onRun?: (request: Parameters<OwnAiRunner["run"]>[0]) => Promise<{
      kind: "finished";
      reply: string;
    }>;
  },
) {
  const dataDir = await createTempDataFolder();
  const prompts: string[] = [];
  const fullBytes: number[] = [];
  const runner = makeRunner({ prompts, fullBytes, ...runnerOpts });
  const core = openTestCore(dataDir, runner);
  const folder = await core.createLibraryGroup({ name: "Audit", description: "" });
  const mind = await core.createMind({ title: "Audit Note", folderId: folder.id });
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: client === "antigravity" ? "Antigravity" : "Claude Code",
    client,
    folderIds: [folder.id],
    propose: true,
  });
  await core.allowDataFlow("agents", `agent:${pairing.id}`);
  await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
  return { core, dataDir, folder, pairing, mind, prompts, fullBytes };
}

async function waitForTurnEnd(core: Core, turnId: string): Promise<NoteTurnEvent> {
  return new Promise<NoteTurnEvent>((resolve) => {
    const off = core.on("agents.noteTurn", (event) => {
      if (event.state !== "working" && event.turnId === turnId) {
        off();
        resolve(event);
      }
    });
  });
}

async function askAndLand(core: Core, input: Parameters<Core["askInNote"]>[0]) {
  const seen: NoteTurnEvent[] = [];
  let targetTurnId = "";
  let settle: ((event: NoteTurnEvent) => void) | null = null;
  const ended = new Promise<NoteTurnEvent>((resolve) => {
    settle = resolve;
  });
  const off = core.on("agents.noteTurn", (event) => {
    if (event.state === "working") return;
    if (targetTurnId && event.turnId === targetTurnId) {
      off();
      settle?.(event);
    } else {
      seen.push(event);
    }
  });
  const start = await core.askInNote(input);
  if (start.kind !== "started") {
    off();
    throw new Error(`Expected started, got ${start.kind}`);
  }
  targetTurnId = start.turnId;
  if (seen.some((each) => each.turnId === targetTurnId)) {
    off();
  } else {
    await ended;
  }
  return start;
}

/** Resends a stored turn through core's public interface the same way the UI's Send does. */
async function resendStoredTurn(
  core: Core,
  mindId: string,
  conversationId: string,
  turn: NoteTurn,
  pairingId: string,
) {
  const start = await askAndLand(core, {
    mindId,
    pairingId,
    conversationId,
    words: turn.request,
    ...(turn.quote !== "" && turn.composed?.kind !== "card-followup" && { quote: turn.quote }),
    ...(turn.purpose && { purpose: turn.purpose }),
    ...(turn.fix && { fix: turn.fix }),
    ...(turn.composed && { composed: turn.composed }),
    ...(turn.fixAsk && { fixAsk: true }),
  });
  if (turn.outcome === "unsent") {
    await core.discardInNote(conversationId, turn.id);
  }
  return start;
}

/** Measures the exact prompt byte count with checking off vs on for a probe input. */
async function measureAntigravityProbe(
  core: Core,
  mindId: string,
  pairingId: string,
  fullBytes: number[],
  probe: Omit<Parameters<Core["askInNote"]>[0], "mindId" | "pairingId">,
): Promise<{ bytesOff: number; bytesOn: number }> {
  await core.updateSettings({ user: { checkAssistantWrites: false } });
  const beforeOff = fullBytes.length;
  await askAndLand(core, { mindId, pairingId, ...probe });
  const bytesOff = fullBytes[beforeOff] ?? 0;

  await core.updateSettings({ user: { checkAssistantWrites: true } });
  const beforeOn = fullBytes.length;
  await askAndLand(core, { mindId, pairingId, ...probe });
  const bytesOn = fullBytes[beforeOn] ?? 0;

  await core.updateSettings({ user: { checkAssistantWrites: false } });
  expect(bytesOn).toBeGreaterThan(bytesOff + 200);
  return { bytesOff, bytesOn };
}

/** Builds a Fix-all sentence list that fits Antigravity with checking off and overflows with checking on. */
async function buildBoundaryFixAll(
  core: Core,
  mindId: string,
  pairingId: string,
  fullBytes: number[],
): Promise<AskedSentence[]> {
  const baseSentences = makeFlaggedSentences(50, "en");
  const { bytesOff, bytesOn } = await measureAntigravityProbe(core, mindId, pairingId, fullBytes, {
    words: "",
    fixAsk: true,
    fix: { sentences: baseSentences, language: "en" },
  });
  const delta = bytesOn - bytesOff;
  // Add exact ASCII padding so rendered Fix lands halfway between checking-off and checking-on limits.
  const targetAdd = 160_000 - bytesOff - Math.floor(delta / 2);
  expect(targetAdd).toBeGreaterThan(100);
  const [first, ...rest] = baseSentences;
  if (!first) throw new Error("Expected sentence");
  const padded: AskedSentence[] = [
    { ...first, sentence: `${first.sentence} ${"p".repeat(targetAdd - 1)}` },
    ...rest,
  ];
  expect(
    utf8.encode(fixRequestWords(padded, "en")).length -
      utf8.encode(fixRequestWords(baseSentences, "en")).length,
  ).toBe(targetAdd);
  return padded;
}

/** Creates a Mind with ~105 kB of Document Search scope so a <=20,000-char CJK typed request reaches 160,000 B. */
async function createWideScopedMind(
  core: Core,
  dataDir: string,
  folderId: string,
  pairingId: string,
  prefix: string,
) {
  const paths = await Promise.all(
    Array.from({ length: 75 }, (_, i) =>
      writeSourceFile(
        dataDir,
        `${prefix}-source-${String(i).padStart(3, "0")}.txt`,
        "Audited quarterly report.",
      ),
    ),
  );
  const wideFolder = await core.createLibraryGroup({ name: `${prefix}-wide`, description: "" });
  const { documents: docs } = await core.addDocuments(paths);
  const documentIds = docs.map((doc) => doc.id);
  await core.moveToFolder({ documentIds, mindIds: [], folderId: wideFolder.id });
  for (let i = 0; i < docs.length; i += 1) {
    const doc = docs[i];
    if (!doc) continue;
    await core.renameDocument(doc.id, `${prefix}${String(i).padStart(3, "0")}${"文".repeat(480)}`);
  }
  await core.updateAgent(pairingId, { folderIds: [ALL_SHARED_ID] });
  return core.createMind({
    title: `${prefix} Wide Scope Note`,
    folderId,
    scope: { folderIds: [], tagIds: [], documentIds },
  });
}

describe("Resending stored Fix/composed requests and oversized held/carried turns (#822)", () => {
  // protects=a 132-sentence Fix all (>50,000 chars) stored as Not sent, held, or running survives Discard+Undo and app restart with its structured fix data intact and resends through the fix path rather than hitting the 20,000 typed limit (#822); fails_when=resending a stored Fix all throws error.noteAsk.tooLong, loses its fix data across restart or Undo, or fails to clear request_payload on discard
  it("persists fix data across Not sent, held, running, Discard+Undo, and restart, and resends >20,000-char Fix all with live quote gating", async () => {
    let signedOut = true;
    let blockRun: ReturnType<typeof gate> | null = null;
    let runStarted: ReturnType<typeof gate> | null = null;
    const prompts: string[] = [];

    const dataDir = await createTempDataFolder();
    const makeLiveRunner = () =>
      makeRunner({
        prompts,
        status: async () => (signedOut ? { kind: "signed-out" } : { kind: "ready" }),
        onRun: async () => {
          runStarted?.open();
          if (blockRun) await blockRun.promise;
          return { kind: "finished", reply: "Fixed." };
        },
      });

    let core = openTestCore(dataDir, makeLiveRunner());
    let mindId = "";
    let folderId = "";
    let pairingId = "";
    let notSentConvId = "";
    let heldConvId = "";
    let runningConvId = "";
    const sentences = makeFlaggedSentences(132, "en");

    try {
      const folder = await core.createLibraryGroup({ name: "Audit", description: "" });
      folderId = folder.id;
      const mind = await core.createMind({ title: "Audit Note", folderId });
      mindId = mind.id;
      const document = await createFixQuoteDocument(core, folderId, sentences);
      await writeFixQuoteMarks(core, mindId, document, sentences);
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folderId],
        propose: true,
      });
      pairingId = pairing.id;
      await core.allowDataFlow("agents", `agent:${pairingId}`);
      await core.allowDataFlow("hosted-agents", `agent:${pairingId}`);

      // 1. Stored as Not sent (preflight signed-out) -> Discard + Undo -> app restart.
      const unsentStart = await core.askInNote({
        mindId,
        pairingId,
        conversationId: null,
        words: "",
        fixAsk: true,
        fix: { sentences, language: "en" },
      });
      if (unsentStart.kind !== "problem" || !unsentStart.conversationId || !unsentStart.turnId) {
        throw new Error(`Expected problem, got ${unsentStart.kind}`);
      }
      notSentConvId = unsentStart.conversationId;
      const storedUnsent = (await core.noteConversation(notSentConvId))[0];
      expect(storedUnsent?.outcome).toBe("unsent");
      expect(storedUnsent?.request.length ?? 0).toBeGreaterThan(50_000);
      expect(storedUnsent?.fix?.sentences).toHaveLength(132);
      expect(storedUnsent?.fixAsk).toBe(true);
      const originalRendered = storedUnsent?.request ?? "";

      // Discard clears request_payload in DB, Undo restores both request and payload.
      expect(await core.discardInNote(notSentConvId, unsentStart.turnId)).toBe(true);
      const checkDb = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const deletedRow = checkDb.get<{ request: string; request_payload: string | null }>(
          "SELECT request, request_payload FROM own_ai_turns WHERE id = ?",
          [unsentStart.turnId],
        );
        expect(deletedRow?.request).toBe("");
        expect(deletedRow?.request_payload).toBeNull();
      } finally {
        checkDb.close();
      }
      expect(
        await core.restoreDiscardedInNote(notSentConvId, unsentStart.turnId, {
          request: originalRendered,
          payload: {
            ...(storedUnsent?.fix && { fix: storedUnsent.fix }),
            fixAsk: true,
          },
        }),
      ).toBe("restored");

      // 2. Stored as held while Request 1 runs, and 3. Stored as running -> restart closes both.
      signedOut = false;
      blockRun = gate();
      runStarted = gate();
      const firstRun = await core.askInNote({
        mindId,
        pairingId,
        conversationId: null,
        words: "First request while holding fix",
      });
      if (firstRun.kind !== "started") throw new Error(`Expected started, got ${firstRun.kind}`);
      heldConvId = firstRun.conversationId;
      await runStarted.promise;

      const heldFix = await core.askInNote({
        mindId,
        pairingId,
        conversationId: heldConvId,
        words: "",
        fixAsk: true,
        fix: { sentences, language: "en" },
      });
      expect(heldFix.kind).toBe("sent");

      const mind2 = await core.createMind({ title: "Running Fix Note", folderId });
      await writeFixQuoteMarks(core, mind2.id, document, sentences);
      runStarted = gate();
      const runningFix = await core.askInNote({
        mindId: mind2.id,
        pairingId,
        conversationId: null,
        words: "",
        fixAsk: true,
        fix: { sentences, language: "en" },
      });
      if (runningFix.kind !== "started") {
        throw new Error(`Expected started, got ${runningFix.kind}`);
      }
      runningConvId = runningFix.conversationId;
      await runStarted.promise;

      // Simulate app restart while one is Not sent (after Undo), one is held, and one is running.
      core.close();
      blockRun = null;
      runStarted = null;
      core = openTestCore(dataDir, makeLiveRunner());

      // A. Not sent (after Discard + Undo + restart) resends through the fix path and reads identically.
      const unsentAfterRestart = (await core.noteConversation(notSentConvId))[0];
      expect(unsentAfterRestart?.outcome).toBe("unsent");
      expect(unsentAfterRestart?.fix?.sentences).toHaveLength(132);
      expect(unsentAfterRestart?.fixAsk).toBe(true);
      if (!unsentAfterRestart) throw new Error("Expected unsentAfterRestart");
      await resendStoredTurn(core, mindId, notSentConvId, unsentAfterRestart, pairingId);
      const resentTurn = (await core.noteConversation(notSentConvId)).at(-1);
      expect(resentTurn?.outcome).toBe("landed");
      expect(resentTurn?.request).toBe(originalRendered);
      expect(prompts.at(-1)).toContain(sentences[131]?.sentence ?? "");
      expect(prompts.at(-1)).toContain(sentences[131]?.quote ?? "");

      // B. Held before restart became Not sent with fix data intact and resends cleanly.
      const heldAfterRestart = (await core.noteConversation(heldConvId)).find(
        (each) => each.outcome === "unsent",
      );
      expect(heldAfterRestart?.fix?.sentences).toHaveLength(132);
      if (!heldAfterRestart) throw new Error("Expected unsent held turn after restart");
      await resendStoredTurn(core, mindId, heldConvId, heldAfterRestart, pairingId);
      const heldResent = (await core.noteConversation(heldConvId)).at(-1);
      expect(heldResent?.outcome).toBe("landed");
      expect(heldResent?.request).toBe(originalRendered);

      // C. Running before restart became stopped (app-closed) with fix data intact and resends cleanly.
      const runningAfterRestart = (await core.noteConversation(runningConvId))[0];
      expect(runningAfterRestart?.outcome).toBe("stopped");
      expect(runningAfterRestart?.problem).toBe("app-closed");
      expect(runningAfterRestart?.fix?.sentences).toHaveLength(132);
      if (!runningAfterRestart) throw new Error("Expected runningAfterRestart");
      await resendStoredTurn(core, mind2.id, runningConvId, runningAfterRestart, pairingId);
      const runningResent = (await core.noteConversation(runningConvId)).at(-1);
      expect(runningResent?.outcome).toBe("landed");
      expect(runningResent?.request).toBe(originalRendered);
    } finally {
      core.close();
    }
  }, 60_000);

  // protects=app-composed requests (web-search, update-citation, meeting-notes, card-followup) over 20,000 chars and typed words survive Not sent, held, running, and app restart, resending composed requests through input.composed and typed requests as typed words (#822); fails_when=composed requests >20,000 chars fail with error.noteAsk.tooLong on resend or lose their composed data across restart
  it("persists composed requests across Not sent, held, running, and restart, and resends >20,000-char composed requests whole", async () => {
    let signedOut = true;
    let blockRun: ReturnType<typeof gate> | null = null;
    let runStarted: ReturnType<typeof gate> | null = null;
    const prompts: string[] = [];

    const dataDir = await createTempDataFolder();
    const makeLiveRunner = () =>
      makeRunner({
        prompts,
        status: async () => (signedOut ? { kind: "signed-out" } : { kind: "ready" }),
        onRun: async () => {
          runStarted?.open();
          if (blockRun) await blockRun.promise;
          return { kind: "finished", reply: "Handled." };
        },
      });

    let core = openTestCore(dataDir, makeLiveRunner());
    const longSentence = `WEB-START ${"detailed claim sentence ".repeat(900)}WEB-END`;
    const longQuote = `UPD-QUOTE ${"source passage excerpt ".repeat(950)}UPD-END`;
    const longTemplate = `TPL-START ${"Board Review Template ".repeat(1000)}TPL-END`;
    const longChange = `CHG-START ${"proposed rewrite summary ".repeat(700)}CHG-END`;
    const typedFollowUp = `TYPED-FOLLOWUP ${"clarify this part ".repeat(600)}END`;
    expect(longSentence.length).toBeGreaterThan(MAX_NOTE_ASK_CHARS);
    expect(longQuote.length).toBeGreaterThan(MAX_NOTE_ASK_CHARS);
    expect(longTemplate.length).toBeGreaterThan(MAX_NOTE_ASK_CHARS);
    expect(longChange.length + typedFollowUp.length).toBeGreaterThan(MAX_NOTE_ASK_CHARS);
    expect(typedFollowUp.length).toBeLessThan(MAX_NOTE_ASK_CHARS);

    try {
      const folder = await core.createLibraryGroup({ name: "Audit", description: "" });
      const mind = await core.createMind({ title: "Composed Note", folderId: folder.id });
      const mindMeeting = await core.createMind({ title: "Meeting Note", folderId: folder.id });
      const sources = await createSourceFolder();
      const [annualDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Annual Report.txt", "Annual report passage."),
      ]);
      if (!annualDoc) throw new Error("Expected Annual Report Document");
      await core.assignDocumentGroup(annualDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      await core.allowDataFlow("agents", `agent:${pairing.id}`);
      await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

      const webStart = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "",
        composed: { kind: "web-search", sentence: longSentence, language: "en" },
      });
      if (webStart.kind !== "problem" || !webStart.conversationId) {
        throw new Error("Expected problem");
      }

      const cardStart = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "",
        composed: {
          kind: "card-followup",
          change: longChange,
          request: typedFollowUp,
          language: "en",
        },
      });
      if (cardStart.kind !== "problem" || !cardStart.conversationId) {
        throw new Error("Expected problem");
      }

      const typedStart = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "Please tighten the opening paragraph.",
      });
      if (typedStart.kind !== "problem" || !typedStart.conversationId) {
        throw new Error("Expected problem");
      }

      signedOut = false;
      blockRun = gate();
      runStarted = gate();
      const blocker = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "Blocker turn",
      });
      if (blocker.kind !== "started") throw new Error("Expected started");
      await runStarted.promise;

      const heldUpd = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: blocker.conversationId,
        words: "",
        fixAsk: true,
        purpose: { kind: "update-citation" },
        composed: {
          kind: "update-citation",
          sentence: "Revenue grew 12%.",
          documentId: annualDoc.id,
          documentName: "Annual Report.pdf",
          newQuote: longQuote,
          language: "en",
        },
      });
      expect(heldUpd.kind).toBe("sent");

      runStarted = gate();
      const runningMeeting = await core.askInNote({
        mindId: mindMeeting.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "",
        purpose: { kind: "meeting-notes" },
        composed: {
          kind: "meeting-notes",
          memo: false,
          templateTitle: longTemplate,
          language: "en",
        },
      });
      if (runningMeeting.kind !== "started") throw new Error("Expected started");
      await runStarted.promise;

      // Restart app.
      core.close();
      blockRun = null;
      runStarted = null;
      core = openTestCore(dataDir, makeLiveRunner());

      const webTurn = (await core.noteConversation(webStart.conversationId))[0];
      expect(webTurn?.composed?.kind).toBe("web-search");
      if (!webTurn) throw new Error("Expected webTurn");
      await resendStoredTurn(core, mind.id, webStart.conversationId, webTurn, pairing.id);
      expect(prompts.at(-1)).toContain(longSentence);

      const cardTurn = (await core.noteConversation(cardStart.conversationId))[0];
      expect(cardTurn?.composed?.kind).toBe("card-followup");
      if (!cardTurn) throw new Error("Expected cardTurn");
      await resendStoredTurn(core, mind.id, cardStart.conversationId, cardTurn, pairing.id);
      expect(prompts.at(-1)).toContain(longChange);
      expect(prompts.at(-1)).toContain(typedFollowUp);
      const cardResent = (await core.noteConversation(cardStart.conversationId)).at(-1);
      expect(cardResent?.quote).toBe(longChange);

      const typedTurn = (await core.noteConversation(typedStart.conversationId))[0];
      expect(typedTurn?.fix).toBeUndefined();
      expect(typedTurn?.composed).toBeUndefined();
      if (!typedTurn) throw new Error("Expected typedTurn");
      await resendStoredTurn(core, mind.id, typedStart.conversationId, typedTurn, pairing.id);
      expect(prompts.at(-1)).toContain("Please tighten the opening paragraph.");

      // Blocker was running typed words before restart (became stopped/app-closed) -> resends as typed words.
      const runningTypedTurn = (await core.noteConversation(blocker.conversationId))[0];
      expect(runningTypedTurn?.outcome).toBe("stopped");
      expect(runningTypedTurn?.problem).toBe("app-closed");
      expect(runningTypedTurn?.fix).toBeUndefined();
      expect(runningTypedTurn?.composed).toBeUndefined();
      if (!runningTypedTurn) throw new Error("Expected runningTypedTurn");
      await resendStoredTurn(core, mind.id, blocker.conversationId, runningTypedTurn, pairing.id);
      expect(prompts.at(-1)).toContain("Blocker turn");

      const updTurn = (await core.noteConversation(blocker.conversationId)).find(
        (each) => each.outcome === "unsent",
      );
      expect(updTurn?.composed?.kind).toBe("update-citation");
      expect(updTurn?.fixAsk).toBe(true);
      expect(updTurn?.purpose).toEqual({ kind: "update-citation" });
      if (!updTurn) throw new Error("Expected unsent update-citation");
      await resendStoredTurn(core, mind.id, blocker.conversationId, updTurn, pairing.id);
      expect(prompts.at(-1)).toContain(longQuote);

      const meetingTurn = (await core.noteConversation(runningMeeting.conversationId))[0];
      expect(meetingTurn?.outcome).toBe("stopped");
      expect(meetingTurn?.problem).toBe("app-closed");
      expect(meetingTurn?.composed?.kind).toBe("meeting-notes");
      if (!meetingTurn) throw new Error("Expected meetingTurn");
      await resendStoredTurn(
        core,
        mindMeeting.id,
        runningMeeting.conversationId,
        meetingTurn,
        pairing.id,
      );
      expect(prompts.at(-1)).toContain(longTemplate);
    } finally {
      core.close();
    }
  });

  // protects=rows written before migration 193 (NULL request_payload) and rows with corrupt request_payload hydrate without throwing, log on corrupt JSON, and resend as typed words; editing a held Fix clears request_payload (#822); fails_when=pre-193 or corrupt rows crash noteConversation or edited held Fixes retain stale fix payloads
  it("handles pre-193 rows, logs and falls back on corrupt payload, and clears payload on held edit", async () => {
    const dataDir = await createTempDataFolder();
    const at = "2026-12-16T08:00:00.000Z";
    const mindId = "00000000-0000-4000-8000-000000000193";
    const pairingId = "00000000-0000-4000-8000-000000000194";
    const convId = "00000000-0000-4000-8000-000000000195";
    const preTurnId = "00000000-0000-4000-8000-000000000196";
    const corruptTurnId = "00000000-0000-4000-8000-000000000197";

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      migrate(
        db,
        migrations.filter((m) => m.version < 193),
      );
      const colsBefore = db
        .all<{ name: string }>("PRAGMA table_info(own_ai_turns)")
        .map((row) => row.name);
      expect(colsBefore).not.toContain("request_payload");
      db.run(
        "INSERT INTO minds (id, title, created_at, updated_at) VALUES (?, 'Legacy Note', ?, ?)",
        [mindId, at, at],
      );
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, created_at, updated_at)
         VALUES (?, ?, ?, 'sess-pre-193', ?, ?)`,
        [convId, mindId, pairingId, at, at],
      );
      db.run(
        `INSERT INTO own_ai_turns
           (id, conversation_id, mind_id, mind_title, request, selection, reply, outcome, created_at, updated_at)
         VALUES (?, ?, ?, 'Legacy Note', 'Pre-193 unsent request', '', '', 'unsent', ?, ?)`,
        [preTurnId, convId, mindId, at, at],
      );
    } finally {
      db.close();
    }

    const warnings: string[] = [];
    const logger: Logger = {
      info: () => undefined,
      warn: (msg) => warnings.push(msg),
      error: () => undefined,
    };
    const prompts: string[] = [];
    let blockRun: ReturnType<typeof gate> | null = null;
    let runStarted: ReturnType<typeof gate> | null = null;
    let core = openTestCore(
      dataDir,
      makeRunner({
        prompts,
        onRun: async () => {
          runStarted?.open();
          if (blockRun) await blockRun.promise;
          return { kind: "finished", reply: "OK." };
        },
      }),
      logger,
    );

    try {
      const upgraded = await core.noteConversation(convId);
      expect(upgraded).toHaveLength(1);
      expect(upgraded[0]?.request).toBe("Pre-193 unsent request");
      expect(upgraded[0]?.fix).toBeUndefined();
      expect(upgraded[0]?.composed).toBeUndefined();
      expect(warnings).toEqual([]);

      core.close();
      const db2 = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db2.run(
          `INSERT INTO own_ai_turns
             (id, conversation_id, mind_id, mind_title, request, selection, reply, request_payload, outcome, created_at, updated_at)
           VALUES (?, ?, ?, 'Legacy Note', 'Corrupt payload turn', '', '', '{not valid json', 'unsent', ?, ?)`,
          [corruptTurnId, convId, mindId, at, at],
        );
      } finally {
        db2.close();
      }
      core = openTestCore(
        dataDir,
        makeRunner({
          prompts,
          onRun: async () => {
            runStarted?.open();
            if (blockRun) await blockRun.promise;
            return { kind: "finished", reply: "OK." };
          },
        }),
        logger,
      );
      const turnsWithCorrupt = await core.noteConversation(convId);
      const corrupt = turnsWithCorrupt.find((t) => t.id === corruptTurnId);
      expect(corrupt?.request).toBe("Corrupt payload turn");
      expect(corrupt?.fix).toBeUndefined();
      expect(corrupt?.composed).toBeUndefined();
      expect(warnings).toContain("agents.ownAiConversation.badRequestPayload");

      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      await core.allowDataFlow("agents", `agent:${pairing.id}`);
      await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

      // Resend both pre-193 and corrupt-payload turns as typed words on the connected pairing.
      if (!upgraded[0] || !corrupt) throw new Error("Expected legacy turns");
      await askAndLand(core, {
        mindId,
        pairingId: pairing.id,
        conversationId: null,
        words: upgraded[0].request,
      });
      expect(prompts.at(-1)).toContain("Pre-193 unsent request");
      await askAndLand(core, {
        mindId,
        pairingId: pairing.id,
        conversationId: null,
        words: corrupt.request,
      });
      expect(prompts.at(-1)).toContain("Corrupt payload turn");

      // Editing a held Fix clears its request_payload so it becomes typed words after restart.
      blockRun = gate();
      runStarted = gate();
      const first = await core.askInNote({
        mindId,
        pairingId: pairing.id,
        conversationId: null,
        words: "Hold a fix behind me",
      });
      if (first.kind !== "started") throw new Error("Expected started");
      await runStarted.promise;

      const held = await core.askInNote({
        mindId,
        pairingId: pairing.id,
        conversationId: first.conversationId,
        words: "",
        fixAsk: true,
        fix: { sentences: makeFlaggedSentences(2, "en"), language: "en" },
      });
      if (held.kind !== "sent") throw new Error("Expected sent");
      expect(
        await core.editHeldInNote({
          conversationId: first.conversationId,
          turnId: held.turnId,
          clientId: "win-1",
          edit: { kind: "open" },
        }),
      ).toBe(true);
      expect(
        await core.editHeldInNote({
          conversationId: first.conversationId,
          turnId: held.turnId,
          clientId: "win-1",
          edit: { kind: "save", words: "Replaced with typed words" },
        }),
      ).toBe(true);

      core.close();
      blockRun = null;
      runStarted = null;
      core = openTestCore(dataDir, makeRunner({ prompts }), logger);
      const editedTurn = (await core.noteConversation(first.conversationId)).find(
        (each) => each.id === held.turnId,
      );
      expect(editedTurn?.outcome).toBe("unsent");
      expect(editedTurn?.request).toBe("Replaced with typed words");
      expect(editedTurn?.fix).toBeUndefined();
      expect(editedTurn?.fixAsk).toBeUndefined();
    } finally {
      core.close();
    }
  });

  // protects=when a held Fix no longer fits Antigravity after checking is switched on meanwhile, only the oversized Fix becomes Not sent with its problem and fix data intact while the next held request starts; resending refuses with the same line while checking stays on and succeeds once checking is off (#822); fails_when=the oversized held Fix makes later held requests Not sent, fails to start the next held request, or loses its fix data
  it("refuses only an oversized held Fix in startHeld when checking is turned on and starts the next held request", async () => {
    let blockFirst: ReturnType<typeof gate> | null = null;
    let firstStarted: ReturnType<typeof gate> | null = null;
    const { core, mind, pairing, prompts, fullBytes } = await setupCore("antigravity", {
      onRun: async (request) => {
        if (request.prompt.includes("First running turn")) {
          firstStarted?.open();
          if (blockFirst) await blockFirst.promise;
        }
        return { kind: "finished", reply: "OK." };
      },
    });
    try {
      const boundaryFix = await buildBoundaryFixAll(core, mind.id, pairing.id, fullBytes);

      blockFirst = gate();
      firstStarted = gate();
      const first = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "First running turn",
      });
      if (first.kind !== "started") throw new Error("Expected started");
      await firstStarted.promise;

      const heldFix = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: first.conversationId,
        words: "",
        fixAsk: true,
        fix: { sentences: boundaryFix, language: "en" },
      });
      if (heldFix.kind !== "sent") throw new Error(`Expected sent, got ${heldFix.kind}`);

      const heldNext = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: first.conversationId,
        words: "Next held request must still start",
      });
      if (heldNext.kind !== "sent") throw new Error(`Expected sent, got ${heldNext.kind}`);

      await core.updateSettings({ user: { checkAssistantWrites: true } });

      const nextLanded = waitForTurnEnd(core, heldNext.turnId);
      blockFirst.open();
      const nextEvent = await nextLanded;
      expect(nextEvent.state).toBe("landed");

      const turns = await core.noteConversation(first.conversationId);
      const fixTurn = turns.find((t) => t.id === heldFix.turnId);
      const nextTurn = turns.find((t) => t.id === heldNext.turnId);
      expect(fixTurn?.outcome).toBe("unsent");
      expect(fixTurn?.problem).toBe("fix-too-much-for-program");
      expect(fixTurn?.fix?.sentences).toHaveLength(boundaryFix.length);
      expect(fixTurn?.fixAsk).toBe(true);
      expect(nextTurn?.outcome).toBe("landed");
      expect(prompts.some((p) => p.includes("Next held request must still start"))).toBe(true);
      expect(prompts.some((p) => p.includes("pppppppp"))).toBe(false);

      // Plain line matches in both English and Simplified Chinese.
      expect(
        translate("en", "noteAsk.problem.fix-too-much-for-program", { agent: "Antigravity" }),
      ).toBe(translate("en", "error.noteAsk.fixAllTooMuchForProgram", { agent: "Antigravity" }));
      expect(
        translate("zh-CN", "noteAsk.problem.fix-too-much-for-program", { agent: "Antigravity" }),
      ).toBe(translate("zh-CN", "error.noteAsk.fixAllTooMuchForProgram", { agent: "Antigravity" }));

      // Resending while checking is still ON refuses with the same line and keeps the Not-sent row intact.
      if (!fixTurn) throw new Error("Expected fixTurn");
      let refused: unknown;
      try {
        await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: first.conversationId,
          words: fixTurn.request,
          ...(fixTurn.fix && { fix: fixTurn.fix }),
          ...(fixTurn.fixAsk && { fixAsk: true }),
        });
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(InvalidInputError);
      expect((refused as InvalidInputError).wording).toEqual({
        key: "error.noteAsk.fixAllTooMuchForProgram",
        values: { agent: "Antigravity" },
      });

      // Turn checking OFF again: resending through fix data succeeds and reads identically.
      await core.updateSettings({ user: { checkAssistantWrites: false } });
      await resendStoredTurn(core, mind.id, first.conversationId, fixTurn, pairing.id);
      const landedFix = (await core.noteConversation(first.conversationId)).at(-1);
      expect(landedFix?.outcome).toBe("landed");
      expect(landedFix?.request).toBe(fixTurn.request);
      expect(prompts.at(-1)).toContain("pppppppp");
      for (const bytes of fullBytes) expect(bytes).toBeLessThan(160_000);
    } finally {
      core.close();
    }
  });

  // protects=when a held composed request or a held typed request no longer fits Antigravity after checking is switched on meanwhile, only that request becomes Not sent with problem too-much-for-program and the next held request starts (#822); fails_when=a held composed or typed request crosses 160,000 bytes or makes later held requests Not sent
  it("refuses only an oversized held composed or held typed request in startHeld and starts the next held request", async () => {
    let blockFirst: ReturnType<typeof gate> | null = null;
    let firstStarted: ReturnType<typeof gate> | null = null;
    const { core, dataDir, folder, mind, pairing, prompts, fullBytes } = await setupCore(
      "antigravity",
      {
        onRun: async (request) => {
          if (request.prompt.includes("Blocker for")) {
            firstStarted?.open();
            if (blockFirst) await blockFirst.promise;
          }
          return { kind: "finished", reply: "OK." };
        },
      },
    );
    try {
      const { bytesOff: baseOff, bytesOn: baseOn } = await measureAntigravityProbe(
        core,
        mind.id,
        pairing.id,
        fullBytes,
        { words: "", composed: { kind: "web-search", sentence: "x", language: "en" } },
      );
      const delta = baseOn - baseOff;
      const composedLen = 160_000 - baseOff - Math.floor(delta / 2);
      const boundarySentence = `COMP-HEAD-${"c".repeat(composedLen - 18)}-COMP-END`;

      blockFirst = gate();
      firstStarted = gate();
      const firstA = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "Blocker for composed",
      });
      if (firstA.kind !== "started") throw new Error("Expected started");
      await firstStarted.promise;

      const heldComp = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: firstA.conversationId,
        words: "",
        composed: { kind: "web-search", sentence: boundarySentence, language: "en" },
      });
      if (heldComp.kind !== "sent") throw new Error(`Expected sent, got ${heldComp.kind}`);

      const heldAfterComp = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: firstA.conversationId,
        words: "After oversized composed",
      });
      if (heldAfterComp.kind !== "sent") throw new Error("Expected sent");

      await core.updateSettings({ user: { checkAssistantWrites: true } });
      const afterCompDone = waitForTurnEnd(core, heldAfterComp.turnId);
      blockFirst.open();
      expect((await afterCompDone).state).toBe("landed");

      const turnsA = await core.noteConversation(firstA.conversationId);
      const compTurn = turnsA.find((t) => t.id === heldComp.turnId);
      expect(compTurn?.outcome).toBe("unsent");
      expect(compTurn?.problem).toBe("too-much-for-program");
      expect(compTurn?.composed?.kind).toBe("web-search");
      expect(turnsA.find((t) => t.id === heldAfterComp.turnId)?.outcome).toBe("landed");
      expect(prompts.some((p) => p.includes("COMP-HEAD-"))).toBe(false);

      await core.updateSettings({ user: { checkAssistantWrites: false } });
      if (!compTurn) throw new Error("Expected compTurn");
      await resendStoredTurn(core, mind.id, firstA.conversationId, compTurn, pairing.id);
      expect(prompts.at(-1)).toContain("COMP-HEAD-");

      // Held typed request (<= 20,000 CJK chars + Document Search scope).
      const scopedMind = await createWideScopedMind(core, dataDir, folder.id, pairing.id, "held");
      const { bytesOff: scopedOff, bytesOn: scopedOn } = await measureAntigravityProbe(
        core,
        scopedMind.id,
        pairing.id,
        fullBytes,
        { words: "x" },
      );
      const neededBytes = 160_000 - scopedOff - Math.floor((scopedOn - scopedOff) / 2);
      const cjkCount = Math.floor(neededBytes / 3);
      expect(cjkCount).toBeGreaterThan(10);
      expect(cjkCount).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
      const boundaryTyped = `${"测".repeat(cjkCount - 2)}终结`;

      blockFirst = gate();
      firstStarted = gate();
      const firstB = await core.askInNote({
        mindId: scopedMind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "Blocker for typed",
      });
      if (firstB.kind !== "started") throw new Error("Expected started");
      await firstStarted.promise;

      const heldTyped = await core.askInNote({
        mindId: scopedMind.id,
        pairingId: pairing.id,
        conversationId: firstB.conversationId,
        words: boundaryTyped,
      });
      if (heldTyped.kind !== "sent") throw new Error(`Expected sent, got ${heldTyped.kind}`);

      const heldAfterTyped = await core.askInNote({
        mindId: scopedMind.id,
        pairingId: pairing.id,
        conversationId: firstB.conversationId,
        words: "After oversized typed",
      });
      if (heldAfterTyped.kind !== "sent") throw new Error("Expected sent");

      await core.updateSettings({ user: { checkAssistantWrites: true } });
      const afterTypedDone = waitForTurnEnd(core, heldAfterTyped.turnId);
      blockFirst.open();
      expect((await afterTypedDone).state).toBe("landed");

      const turnsB = await core.noteConversation(firstB.conversationId);
      const typedTurn = turnsB.find((t) => t.id === heldTyped.turnId);
      expect(typedTurn?.outcome).toBe("unsent");
      expect(typedTurn?.problem).toBe("too-much-for-program");
      expect(typedTurn?.request).toBe(boundaryTyped);
      expect(turnsB.find((t) => t.id === heldAfterTyped.turnId)?.outcome).toBe("landed");
      expect(prompts.some((p) => p.includes("测测测测"))).toBe(false);

      await core.updateSettings({ user: { checkAssistantWrites: false } });
      if (!typedTurn) throw new Error("Expected typedTurn");
      await resendStoredTurn(core, scopedMind.id, firstB.conversationId, typedTurn, pairing.id);
      expect(prompts.at(-1)).toContain("测测测测");

      for (const bytes of fullBytes) expect(bytes).toBeLessThan(160_000);
    } finally {
      core.close();
    }
  });

  // protects=when a sendNow carried Fix, composed, or typed request in handOn no longer fits Antigravity after checking is switched on meanwhile, only that request becomes Not sent and the next carried request starts (#822); fails_when=handOn drops every remaining carried request to unsent or delivers an oversized prompt
  it("refuses only an oversized carried Fix, composed, or typed request in handOn and starts the next carried request", async () => {
    let blockFirst: ReturnType<typeof gate> | null = null;
    let firstStarted: ReturnType<typeof gate> | null = null;
    const { core, dataDir, folder, mind, pairing, prompts, fullBytes } = await setupCore(
      "antigravity",
      {
        onRun: async (request) => {
          if (request.prompt.includes("Carrier blocker")) {
            firstStarted?.open();
            if (blockFirst) await blockFirst.promise;
          }
          return { kind: "finished", reply: "OK." };
        },
      },
    );
    try {
      const boundaryFix = await buildBoundaryFixAll(core, mind.id, pairing.id, fullBytes);
      const { bytesOff: baseOff, bytesOn: baseOn } = await measureAntigravityProbe(
        core,
        mind.id,
        pairing.id,
        fullBytes,
        { words: "", composed: { kind: "web-search", sentence: "x", language: "en" } },
      );
      const composedLen = 160_000 - baseOff - Math.floor((baseOn - baseOff) / 2);
      const boundarySentence = `CARRY-COMP-${"k".repeat(composedLen - 19)}-CARRY-END`;

      const scopedMind = await createWideScopedMind(core, dataDir, folder.id, pairing.id, "carry");
      const { bytesOff: sOff, bytesOn: sOn } = await measureAntigravityProbe(
        core,
        scopedMind.id,
        pairing.id,
        fullBytes,
        { words: "x" },
      );
      const cjkCount = Math.floor((160_000 - sOff - Math.floor((sOn - sOff) / 2)) / 3);
      expect(cjkCount).toBeGreaterThan(10);
      expect(cjkCount).toBeLessThanOrEqual(MAX_NOTE_ASK_CHARS);
      const boundaryTyped = `${"验".repeat(cjkCount - 2)}完毕`;

      const cases: Array<{
        label: string;
        targetMindId: string;
        oversizedInput: Omit<
          Parameters<Core["askInNote"]>[0],
          "mindId" | "pairingId" | "conversationId"
        >;
        expectedProblem: NoteTurnProblem;
        marker: string;
      }> = [
        {
          label: "fix",
          targetMindId: mind.id,
          oversizedInput: {
            words: "",
            fixAsk: true,
            fix: { sentences: boundaryFix, language: "en" },
          },
          expectedProblem: "fix-too-much-for-program",
          marker: "pppppppp",
        },
        {
          label: "composed",
          targetMindId: mind.id,
          oversizedInput: {
            words: "",
            composed: { kind: "web-search", sentence: boundarySentence, language: "en" },
          },
          expectedProblem: "too-much-for-program",
          marker: "CARRY-COMP-",
        },
        {
          label: "typed",
          targetMindId: scopedMind.id,
          oversizedInput: { words: boundaryTyped },
          expectedProblem: "too-much-for-program",
          marker: "验验验验",
        },
      ];

      for (const c of cases) {
        await core.updateSettings({ user: { checkAssistantWrites: false } });
        blockFirst = gate();
        firstStarted = gate();
        const blocker = await core.askInNote({
          mindId: c.targetMindId,
          pairingId: pairing.id,
          conversationId: null,
          words: `Carrier blocker ${c.label}`,
        });
        if (blocker.kind !== "started") throw new Error("Expected started");
        await firstStarted.promise;

        const firstCarried = await core.askInNote({
          mindId: c.targetMindId,
          pairingId: pairing.id,
          conversationId: blocker.conversationId,
          ...c.oversizedInput,
        });
        if (firstCarried.kind !== "sent") throw new Error("Expected sent");
        const secondCarried = await core.askInNote({
          mindId: c.targetMindId,
          pairingId: pairing.id,
          conversationId: blocker.conversationId,
          words: `Second carried after ${c.label}`,
        });
        if (secondCarried.kind !== "sent") throw new Error("Expected sent");

        await core.sendNowInNote(blocker.conversationId, firstCarried.turnId);
        await core.sendNowInNote(blocker.conversationId, secondCarried.turnId);

        await core.updateSettings({ user: { checkAssistantWrites: true } });

        const secondDone = waitForTurnEnd(core, secondCarried.turnId);
        blockFirst.open();
        expect((await secondDone).state).toBe("landed");

        const turns = await core.noteConversation(blocker.conversationId);
        const refusedTurn = turns.find((t) => t.id === firstCarried.turnId);
        const nextTurn = turns.find((t) => t.id === secondCarried.turnId);
        expect(refusedTurn?.outcome).toBe("unsent");
        expect(refusedTurn?.problem).toBe(c.expectedProblem);
        expect(nextTurn?.outcome).toBe("landed");
        expect(prompts.some((p) => p.includes(`Second carried after ${c.label}`))).toBe(true);
        expect(prompts.some((p) => p.includes(c.marker))).toBe(false);
      }

      for (const bytes of fullBytes) expect(bytes).toBeLessThan(160_000);
    } finally {
      core.close();
    }
  });

  // protects=deleting a conversation erases every User- and Note-bearing text column in own_ai_turns (including request_payload and purpose) for landed and Not sent Fix all, composed, and typed turns (#822); fails_when=a deleted conversation still holds a Note sentence or typed word in any text column of own_ai_turns
  it("erases every text column in own_ai_turns when a conversation with Fix all, composed, and typed turns is deleted", async () => {
    const setup = await setupCore("claude-code");
    let core = setup.core;
    const { dataDir, folder, pairing } = setup;
    try {
      const mind = await core.createMind({
        title: "Confidential Merger Memo",
        folderId: folder.id,
      });

      const landedFixSentenceA = "SENTENCE-LANDED-FIX-ALPHA-9182";
      const landedFixSentenceB = "SENTENCE-LANDED-FIX-BETA-9183";
      const landedComposedSentence = "SENTENCE-LANDED-COMPOSED-9184";
      const landedComposedTyped = "TYPED-LANDED-COMPOSED-9185";
      const landedTypedWord = "TYPED-LANDED-PLAIN-9186";

      const unsentFixSentenceA = "SENTENCE-UNSENT-FIX-ALPHA-9187";
      const unsentFixSentenceB = "SENTENCE-UNSENT-FIX-BETA-9188";
      const unsentComposedSentence = "SENTENCE-UNSENT-COMPOSED-9189";
      const unsentComposedTyped = "TYPED-UNSENT-COMPOSED-9190";
      const unsentTypedWord = "TYPED-UNSENT-PLAIN-9191";

      // 1. Landed Fix all
      const landedFix = await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: null,
        words: "",
        fixAsk: true,
        fix: {
          language: "en",
          sentences: [
            { sentence: landedFixSentenceA, verdict: "contradicted" },
            { sentence: landedFixSentenceB, verdict: "overstated" },
          ],
        },
      });
      const convId = landedFix.conversationId;

      // 2. Landed composed request (card-followup)
      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: convId,
        words: "",
        composed: {
          kind: "card-followup",
          change: landedComposedSentence,
          request: landedComposedTyped,
          language: "en",
        },
      });

      // 3. Landed typed request
      await askAndLand(core, {
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: convId,
        words: `Please rewrite ${landedTypedWord}.`,
      });

      // Reopen with signed-out status so the next three requests store as Not sent in the same conversation.
      core.close();
      core = openTestCore(
        dataDir,
        makeRunner({ prompts: [], status: async () => ({ kind: "signed-out" }) }),
      );

      // 4-6. Not sent Fix all, composed (with update-citation purpose target), and typed requests
      const unsentFix = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: convId,
        words: "",
        fixAsk: true,
        fix: {
          language: "en",
          sentences: [
            { sentence: unsentFixSentenceA, verdict: "contradicted" },
            { sentence: unsentFixSentenceB, verdict: "not-found" },
          ],
        },
      });
      expect(unsentFix.kind).toBe("problem");

      const unsentComposed = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: convId,
        words: "",
        fixAsk: true,
        purpose: {
          kind: "update-citation",
          target: {
            blockId: "b-1",
            before: "",
            sentence: unsentComposedSentence,
            after: "",
            documentId: "d-1",
            newContentHash: "hash-1",
          },
        },
        composed: {
          kind: "card-followup",
          change: unsentComposedSentence,
          request: unsentComposedTyped,
          language: "en",
        },
      });
      expect(unsentComposed.kind).toBe("problem");

      const unsentTyped = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: convId,
        words: `Check ${unsentTypedWord}.`,
      });
      expect(unsentTyped.kind).toBe("problem");

      const beforeTurns = await core.noteConversation(convId);
      expect(beforeTurns).toHaveLength(6);
      expect(beforeTurns.filter((t) => t.outcome === "landed")).toHaveLength(3);
      expect(beforeTurns.filter((t) => t.outcome === "unsent")).toHaveLength(3);

      await core.deleteNoteConversation(convId);

      const needles = [
        landedFixSentenceA,
        landedFixSentenceB,
        landedComposedSentence,
        landedComposedTyped,
        landedTypedWord,
        unsentFixSentenceA,
        unsentFixSentenceB,
        unsentComposedSentence,
        unsentComposedTyped,
        unsentTypedWord,
        "Confidential Merger Memo",
      ];

      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const textCols = db
          .all<{ name: string; type: string }>("PRAGMA table_info(own_ai_turns)")
          .filter((col) => col.type.toUpperCase().includes("TEXT"))
          .map((col) => col.name);
        expect(textCols).toContain("request_payload");
        expect(textCols).toContain("purpose");
        expect(textCols).toContain("request");

        const rows = db.all<Record<string, unknown>>(
          `SELECT ${textCols.join(", ")} FROM own_ai_turns WHERE conversation_id = ?`,
          [convId],
        );
        expect(rows).toHaveLength(6);

        const leaks: { col: string; needle: string }[] = [];
        for (const row of rows) {
          for (const col of textCols) {
            const val = row[col];
            if (typeof val !== "string" || val === "") continue;
            for (const needle of needles) {
              if (val.includes(needle)) leaks.push({ col, needle });
            }
          }
        }
        expect(leaks).toEqual([]);
      } finally {
        db.close();
      }
    } finally {
      core.close();
    }
  });

  // protects=Discard erases every content column and Undo restores the whole request (words, selected words, purpose, payload, mind_title, problem, problem_detail) so every content column matches before Discard and resending after restart goes through the same path (#822); fails_when=Discard leaves content behind or Undo drops selection, purpose, payload, mind_title, problem, or problem_detail
  it("restores every content column on Undo after Discard for Check, Write notes with template, Update the sentence, selected words, and Fix all, then resends the same way after restart", async () => {
    const setup = await setupCore("claude-code", {
      status: async () => ({ kind: "signed-out" }),
    });
    let core = setup.core;
    const { dataDir, folder, pairing } = setup;
    try {
      const mind = await core.createMind({
        title: "Board Packet Draft",
        folderId: folder.id,
      });
      const sources = await createSourceFolder();
      const [q4Doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Q4 Report.txt", "Margin reached 24% in Q4."),
      ]);
      if (!q4Doc) throw new Error("Expected Q4 Report Document");
      await core.assignDocumentGroup(q4Doc.id, folder.id);

      const fixSentences = Array.from({ length: 55 }, (_, i) => ({
        sentence: `Board Fix claim ${i + 1}: ${"x".repeat(380)} end.`,
        verdict: "contradicted" as const,
      }));
      const cases: {
        label: string;
        input: Parameters<Core["askInNote"]>[0];
        assertResent: (resent: NoteTurn, prompt: string) => void;
      }[] = [
        {
          label: "check",
          input: {
            mindId: mind.id,
            pairingId: pairing.id,
            conversationId: null,
            words: "Check this Note against the shared files.",
            purpose: { kind: "check", again: true },
          },
          assertResent: (resent, prompt) => {
            expect(resent.purpose).toEqual({ kind: "check", again: true });
            expect(prompt).toContain("Check this Note against the shared files.");
          },
        },
        {
          label: "write-notes-template",
          input: {
            mindId: mind.id,
            pairingId: pairing.id,
            conversationId: null,
            words: "",
            purpose: { kind: "meeting-notes", templateId: "tpl-board-review" },
            composed: {
              kind: "meeting-notes",
              memo: false,
              templateTitle: "Board Review Brief",
              language: "en",
            },
          },
          assertResent: (resent, prompt) => {
            expect(resent.purpose).toEqual({
              kind: "meeting-notes",
              templateId: "tpl-board-review",
            });
            expect(resent.composed).toEqual({
              kind: "meeting-notes",
              memo: false,
              templateTitle: "Board Review Brief",
              language: "en",
            });
            expect(prompt).toContain("Board Review Brief");
          },
        },
        {
          label: "update-citation",
          input: {
            mindId: mind.id,
            pairingId: pairing.id,
            conversationId: null,
            words: "",
            fixAsk: true,
            purpose: {
              kind: "update-citation",
              target: {
                blockId: "blk-42",
                before: "Prior line.",
                sentence: "Margin reached 22%.",
                after: "Next line.",
                documentId: "doc-99",
                newContentHash: "sha-new-99",
              },
            },
            composed: {
              kind: "update-citation",
              sentence: "Margin reached 22%.",
              documentId: q4Doc.id,
              documentName: "Q4 Report.pdf",
              newQuote: "Margin reached 24% in Q4.",
              language: "en",
            },
          },
          assertResent: (resent, prompt) => {
            expect(resent.fixAsk).toBe(true);
            expect(resent.purpose).toEqual({
              kind: "update-citation",
              target: {
                blockId: "blk-42",
                before: "Prior line.",
                sentence: "Margin reached 22%.",
                after: "Next line.",
                documentId: "doc-99",
                newContentHash: "sha-new-99",
              },
            });
            expect(resent.composed?.kind).toBe("update-citation");
            expect(prompt).toContain("Margin reached 24% in Q4.");
          },
        },
        {
          label: "selected-words",
          input: {
            mindId: mind.id,
            pairingId: pairing.id,
            conversationId: null,
            words: "",
            quote: "Selected confidential sentence 7419.",
            composed: {
              kind: "selection",
              action: "explain",
              interfaceLanguage: "en",
            },
          },
          assertResent: (resent, prompt) => {
            expect(resent.quote).toBe("Selected confidential sentence 7419.");
            expect(resent.composed).toEqual({
              kind: "selection",
              action: "explain",
              interfaceLanguage: "en",
            });
            expect(prompt).toContain("Selected confidential sentence 7419.");
          },
        },
        {
          label: "fix-all",
          input: {
            mindId: mind.id,
            pairingId: pairing.id,
            conversationId: null,
            words: "",
            fixAsk: true,
            fix: { sentences: fixSentences, language: "en" },
          },
          assertResent: (resent, prompt) => {
            expect(resent.fixAsk).toBe(true);
            expect(resent.fix?.sentences).toHaveLength(55);
            expect(resent.request.length).toBeGreaterThan(20_000);
            expect(prompt).toContain("Board Fix claim 55:");
          },
        },
      ];

      const readRow = (turnId: string) => {
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        try {
          const cols = db
            .all<{ name: string }>("PRAGMA table_info(own_ai_turns)")
            .map((col) => col.name)
            .filter((name) => name !== "updated_at" && name !== "deleted_at");
          const row = db.get<Record<string, unknown>>(
            `SELECT ${cols.join(", ")} FROM own_ai_turns WHERE id = ?`,
            [turnId],
          );
          return { cols, row };
        } finally {
          db.close();
        }
      };

      const saved: {
        label: string;
        convId: string;
        turnId: string;
        assertResent: (resent: NoteTurn, prompt: string) => void;
      }[] = [];

      for (const c of cases) {
        const start = await core.askInNote(c.input);
        expect(start.kind, c.label).toBe("problem");
        if (start.kind !== "problem" || !start.conversationId || !start.turnId) {
          throw new Error(`Expected stored problem turn for ${c.label}`);
        }
        const convId = start.conversationId;
        const turnId = start.turnId;
        const beforeTurn = (await core.noteConversation(convId)).find((t) => t.id === turnId);
        if (!beforeTurn) throw new Error(`Missing turn for ${c.label}`);
        const { row: beforeRow } = readRow(turnId);

        expect(await core.discardInNote(convId, turnId), c.label).toBe(true);

        // Verify Discard erased every content column on disk.
        const { row: discardedRow } = readRow(turnId);
        expect(discardedRow?.request, c.label).toBe("");
        expect(discardedRow?.selection, c.label).toBe("");
        expect(discardedRow?.purpose, c.label).toBeNull();
        expect(discardedRow?.request_payload, c.label).toBeNull();
        expect(discardedRow?.problem, c.label).toBeNull();
        expect(discardedRow?.problem_detail, c.label).toBeNull();
        expect(discardedRow?.mind_title, c.label).toBe("");

        // Undo restores the whole turn via the single restore input object.
        const restorePayload =
          beforeTurn.fix || beforeTurn.composed || beforeTurn.fixAsk
            ? {
                ...(beforeTurn.fix && { fix: beforeTurn.fix }),
                ...(beforeTurn.composed && { composed: beforeTurn.composed }),
                ...(beforeTurn.fixAsk && { fixAsk: true as const }),
              }
            : undefined;
        expect(
          await core.restoreDiscardedInNote(convId, turnId, {
            request: beforeTurn.request,
            ...(beforeTurn.quote !== "" && { quote: beforeTurn.quote }),
            ...(beforeTurn.purpose && { purpose: beforeTurn.purpose }),
            ...(restorePayload && { payload: restorePayload }),
            ...(beforeTurn.mindTitle !== "" && { mindTitle: beforeTurn.mindTitle }),
            problem: beforeTurn.problem,
            ...(beforeTurn.agent && { agent: beforeTurn.agent }),
            ...(beforeTurn.client && { client: beforeTurn.client }),
            ...(beforeTurn.limit && { limit: beforeTurn.limit }),
            ...(beforeTurn.versions && { versions: beforeTurn.versions }),
          }),
          c.label,
        ).toBe("restored");

        const { row: afterRow } = readRow(turnId);
        expect(afterRow, c.label).toEqual(beforeRow);
        saved.push({ label: c.label, convId, turnId, assertResent: c.assertResent });
      }

      // Restart with a ready runner and verify Send again works identically for all 5 kinds.
      core.close();
      const prompts: string[] = [];
      core = openTestCore(dataDir, makeRunner({ prompts }));
      for (const item of saved) {
        const stored = (await core.noteConversation(item.convId)).find((t) => t.id === item.turnId);
        if (!stored) throw new Error(`Missing restored turn after restart for ${item.label}`);
        const sent = await resendStoredTurn(core, mind.id, item.convId, stored, pairing.id);
        const resent = (await core.noteConversation(item.convId)).find((t) => t.id === sent.turnId);
        if (!resent) throw new Error(`Missing resent turn for ${item.label}`);
        item.assertResent(resent, prompts.at(-1) ?? "");
      }
    } finally {
      core.close();
    }
  });

  // protects=Undo restores Not sent rows for Note titles holding \p{Cf} characters or over 500 characters, replaces bad optional fields with titleOf/nothing plus a warning instead of refusing, and still refuses missing request or wrong-typed request/quote/payload (#822); fails_when=Undo refuses on ordinary Note titles or bad optional metadata, or accepts wrong-typed request/quote/payload
  it("restores on Undo for emoji-joiner, RTL, ZWNJ, soft-hyphen, and 600-char Note titles and falls back with warnings on bad optional fields", async () => {
    const warnings: { event: string; fields?: Record<string, unknown> }[] = [];
    const log: Logger = {
      info: () => undefined,
      warn: (event, fields) => {
        warnings.push({ event, ...(fields && { fields }) });
      },
      error: () => undefined,
    };
    const dataDir = await createTempDataFolder();
    const core = openTestCore(
      dataDir,
      makeRunner({ prompts: [], status: async () => ({ kind: "signed-out" }) }),
      log,
    );
    try {
      const folder = await core.createLibraryGroup({ name: "Titles", description: "" });
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      await core.allowDataFlow("agents", `agent:${pairing.id}`);
      await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);

      const titles = [
        { label: "emoji-joiner", title: "Trip 👨‍👩‍👧" },
        { label: "arabic-rtl", title: "تقرير \u200F2026" },
        { label: "persian-zwnj", title: "برنامه\u200Cریزی مالی" },
        { label: "german-soft-hyphen", title: "Arbeits\u00ADplan 2026" },
        { label: "600-chars", title: `Long title ${"x".repeat(589)}` },
      ];
      expect(titles[4]?.title.length).toBe(600);

      let sampleConvId = "";
      let sampleTurnId = "";
      let sampleTitle = "";
      for (const each of titles) {
        const note = await core.createMind({ title: each.title, folderId: folder.id });
        const start = await core.askInNote({
          mindId: note.id,
          pairingId: pairing.id,
          conversationId: null,
          words: `Question for ${each.label}`,
        });
        if (start.kind !== "problem" || !start.conversationId || !start.turnId) {
          throw new Error(`Expected stored problem turn for ${each.label}`);
        }
        const before = (await core.noteConversation(start.conversationId)).find(
          (t) => t.id === start.turnId,
        );
        expect(before?.mindTitle, each.label).toBe(each.title);
        expect(await core.discardInNote(start.conversationId, start.turnId), each.label).toBe(true);
        expect(
          await core.restoreDiscardedInNote(start.conversationId, start.turnId, {
            request: before?.request ?? "",
            mindTitle: before?.mindTitle,
            problem: before?.problem,
            ...(before?.agent && { agent: before.agent }),
            ...(before?.client && { client: before.client }),
          }),
          each.label,
        ).toBe("restored");
        const after = (await core.noteConversation(start.conversationId)).find(
          (t) => t.id === start.turnId,
        );
        expect(after?.mindTitle, each.label).toBe(each.title);
        expect(after?.request, each.label).toBe(`Question for ${each.label}`);
        expect(after?.problem, each.label).toBe("signed-out");
        sampleConvId = start.conversationId;
        sampleTurnId = start.turnId;
        sampleTitle = each.title;
      }

      // Bad optional fields warn and fall back (titleOf for mindTitle, nothing for the rest) without refusing.
      expect(await core.discardInNote(sampleConvId, sampleTurnId)).toBe(true);
      warnings.length = 0;
      expect(
        await core.restoreDiscardedInNote(sampleConvId, sampleTurnId, {
          request: "Restored despite bad optional fields",
          mindTitle: 42 as unknown as string,
          purpose: { kind: "not-a-purpose" } as unknown as NoteTurn["purpose"],
          problem: "not-a-problem" as unknown as NoteTurn["problem"],
          agent: 123 as unknown as string,
          client: "not-a-client" as unknown as NoteTurn["client"],
          limit: { kind: "bogus" } as unknown as NoteTurn["limit"],
          versions: { found: 1, lowest: 2 } as unknown as NoteTurn["versions"],
        }),
      ).toBe("restored");
      const fallbackTurn = (await core.noteConversation(sampleConvId)).find(
        (t) => t.id === sampleTurnId,
      );
      expect(fallbackTurn?.request).toBe("Restored despite bad optional fields");
      expect(fallbackTurn?.mindTitle).toBe(sampleTitle);
      expect(fallbackTurn?.purpose).toBeUndefined();
      expect(fallbackTurn?.problem).toBeNull();
      expect(fallbackTurn?.agent).toBe("Claude Code");
      expect(fallbackTurn?.client).toBe("claude-code");
      expect(fallbackTurn?.limit).toBeUndefined();
      expect(fallbackTurn?.versions).toBeUndefined();
      const fallbackDb = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const rawFallback = fallbackDb.get<{ problem_detail: string | null }>(
          "SELECT problem_detail FROM own_ai_turns WHERE id = ?",
          [sampleTurnId],
        );
        expect(rawFallback?.problem_detail).toBeNull();
      } finally {
        fallbackDb.close();
      }
      const warnedFields = warnings
        .filter((w) => w.event === "agents.ownAiConversation.badRestoreField")
        .map((w) => w.fields?.field);
      expect(warnedFields).toEqual(
        expect.arrayContaining([
          "mindTitle",
          "purpose",
          "problem",
          "agent",
          "client",
          "limit",
          "versions",
        ]),
      );

      // Missing request or wrong type for request, quote, or payload still refuses.
      expect(await core.discardInNote(sampleConvId, sampleTurnId)).toBe(true);
      await expect(
        core.restoreDiscardedInNote(sampleConvId, sampleTurnId, { request: "   " }),
      ).rejects.toThrow(InvalidInputError);
      await expect(
        core.restoreDiscardedInNote(sampleConvId, sampleTurnId, {
          request: 123 as unknown as string,
        }),
      ).rejects.toThrow(InvalidInputError);
      await expect(
        core.restoreDiscardedInNote(sampleConvId, sampleTurnId, {
          request: "Keep me",
          quote: 123 as unknown as string,
        }),
      ).rejects.toThrow(InvalidInputError);
      await expect(
        core.restoreDiscardedInNote(sampleConvId, sampleTurnId, {
          request: "Keep me",
          payload: "not-an-object" as unknown as NonNullable<NoteTurn["fix"]> as never,
        }),
      ).rejects.toThrow(InvalidInputError);
    } finally {
      core.close();
    }
  });

  // protects=Discard and Undo restore an oversized held typed, Fix all, or composed request without refusing on size; Send then refuses with the same plain line and succeeds once it fits, both in-process and after a restart between Undo and Send (#822); fails_when=Undo refuses oversized Not sent rows or loses structured data across Undo/restart
  it("undoes discarded oversized held typed, Fix all, and composed requests, refuses Send with the same line, and sends once it fits (with and without restart)", async () => {
    let blockFirst: ReturnType<typeof gate> | null = null;
    let firstStarted: ReturnType<typeof gate> | null = null;
    const setup = await setupCore("antigravity", {
      onRun: async (request) => {
        if (request.prompt.includes("Blocker undo-oversized")) {
          firstStarted?.open();
          if (blockFirst) await blockFirst.promise;
        }
        return { kind: "finished", reply: "OK." };
      },
    });
    let core = setup.core;
    const { dataDir, folder, mind, pairing, prompts, fullBytes } = setup;
    try {
      const boundaryFix = await buildBoundaryFixAll(core, mind.id, pairing.id, fullBytes);
      const { bytesOff: baseOff, bytesOn: baseOn } = await measureAntigravityProbe(
        core,
        mind.id,
        pairing.id,
        fullBytes,
        { words: "", composed: { kind: "web-search", sentence: "x", language: "en" } },
      );
      const composedLen = 160_000 - baseOff - Math.floor((baseOn - baseOff) / 2);
      const boundarySentence = `UNDO-COMP-${"m".repeat(composedLen - 18)}-UNDO-END`;

      const scopedMind = await createWideScopedMind(core, dataDir, folder.id, pairing.id, "undo");
      const { bytesOff: sOff, bytesOn: sOn } = await measureAntigravityProbe(
        core,
        scopedMind.id,
        pairing.id,
        fullBytes,
        { words: "x" },
      );
      const cjkCount = Math.floor((160_000 - sOff - Math.floor((sOn - sOff) / 2)) / 3);
      const boundaryTyped = `${"恢".repeat(cjkCount - 2)}复完`;

      const cases: Array<{
        label: string;
        targetMindId: string;
        input: Omit<Parameters<Core["askInNote"]>[0], "mindId" | "pairingId" | "conversationId">;
        expectedProblem: NoteTurnProblem;
        expectedErrorKey:
          | "error.noteAsk.fixAllTooMuchForProgram"
          | "error.noteAsk.tooMuchForProgram";
        marker: string;
      }> = [
        {
          label: "typed",
          targetMindId: scopedMind.id,
          input: { words: boundaryTyped },
          expectedProblem: "too-much-for-program",
          expectedErrorKey: "error.noteAsk.tooMuchForProgram",
          marker: "恢恢恢恢",
        },
        {
          label: "fix-all",
          targetMindId: mind.id,
          input: {
            words: "",
            fixAsk: true,
            fix: { sentences: boundaryFix, language: "en" },
          },
          expectedProblem: "fix-too-much-for-program",
          expectedErrorKey: "error.noteAsk.fixAllTooMuchForProgram",
          marker: "pppppppp",
        },
        {
          label: "composed",
          targetMindId: mind.id,
          input: {
            words: "",
            composed: { kind: "web-search", sentence: boundarySentence, language: "en" },
          },
          expectedProblem: "too-much-for-program",
          expectedErrorKey: "error.noteAsk.tooMuchForProgram",
          marker: "UNDO-COMP-",
        },
      ];

      for (const restart of [false, true]) {
        const phase = restart ? "restart" : "live";
        for (const c of cases) {
          const tag = `${phase}:${c.label}`;
          await core.updateSettings({ user: { checkAssistantWrites: false } });
          blockFirst = gate();
          firstStarted = gate();
          const blocker = await core.askInNote({
            mindId: c.targetMindId,
            pairingId: pairing.id,
            conversationId: null,
            words: `Blocker undo-oversized ${tag}`,
          });
          if (blocker.kind !== "started") throw new Error(`Expected started for ${tag}`);
          await firstStarted.promise;

          const held = await core.askInNote({
            mindId: c.targetMindId,
            pairingId: pairing.id,
            conversationId: blocker.conversationId,
            ...c.input,
          });
          if (held.kind !== "sent") throw new Error(`Expected sent for ${tag}`);

          await core.updateSettings({ user: { checkAssistantWrites: true } });
          const blockerDone = waitForTurnEnd(core, blocker.turnId);
          blockFirst.open();
          expect((await blockerDone).state, tag).toBe("landed");

          const oversized = (await core.noteConversation(blocker.conversationId)).find(
            (t) => t.id === held.turnId,
          );
          expect(oversized?.outcome, tag).toBe("unsent");
          expect(oversized?.problem, tag).toBe(c.expectedProblem);
          if (!oversized) throw new Error(`Missing oversized turn for ${tag}`);

          // Discard, then Undo: must succeed even though the request currently exceeds the host bound.
          expect(await core.discardInNote(blocker.conversationId, held.turnId), tag).toBe(true);
          const payload =
            oversized.fix || oversized.composed || oversized.fixAsk
              ? {
                  ...(oversized.fix && { fix: oversized.fix }),
                  ...(oversized.composed && { composed: oversized.composed }),
                  ...(oversized.fixAsk && { fixAsk: true as const }),
                }
              : undefined;
          expect(
            await core.restoreDiscardedInNote(blocker.conversationId, held.turnId, {
              request: oversized.request,
              ...(oversized.quote !== "" && { quote: oversized.quote }),
              ...(oversized.purpose && { purpose: oversized.purpose }),
              ...(payload && { payload }),
              ...(oversized.mindTitle !== "" && { mindTitle: oversized.mindTitle }),
              problem: oversized.problem,
              ...(oversized.agent && { agent: oversized.agent }),
              ...(oversized.client && { client: oversized.client }),
            }),
            tag,
          ).toBe("restored");

          if (restart) {
            core.close();
            core = openTestCore(
              dataDir,
              makeRunner({
                prompts,
                fullBytes,
                onRun: async (request) => {
                  if (request.prompt.includes("Blocker undo-oversized")) {
                    firstStarted?.open();
                    if (blockFirst) await blockFirst.promise;
                  }
                  return { kind: "finished", reply: "OK." };
                },
              }),
            );
          }

          const restored = (await core.noteConversation(blocker.conversationId)).find(
            (t) => t.id === held.turnId,
          );
          expect(restored?.outcome, tag).toBe("unsent");
          expect(restored?.problem, tag).toBe(c.expectedProblem);
          expect(restored?.request, tag).toBe(oversized.request);
          if (!restored) throw new Error(`Missing restored turn for ${tag}`);

          // Send while still oversized: refused with the exact same plain line and row stays intact.
          let refused: unknown;
          try {
            await resendStoredTurn(
              core,
              c.targetMindId,
              blocker.conversationId,
              restored,
              pairing.id,
            );
          } catch (error) {
            refused = error;
          }
          expect(refused, tag).toBeInstanceOf(InvalidInputError);
          expect((refused as InvalidInputError).wording?.key, tag).toBe(c.expectedErrorKey);
          const stillThere = (await core.noteConversation(blocker.conversationId)).find(
            (t) => t.id === held.turnId,
          );
          expect(stillThere?.outcome, tag).toBe("unsent");

          // Turn checking off so it fits again: Send lands cleanly through the same path.
          await core.updateSettings({ user: { checkAssistantWrites: false } });
          const sent = await resendStoredTurn(
            core,
            c.targetMindId,
            blocker.conversationId,
            restored,
            pairing.id,
          );
          expect(sent.kind, tag).toBe("started");
          expect(prompts.at(-1), tag).toContain(c.marker);
        }
      }

      for (const bytes of fullBytes) expect(bytes).toBeLessThan(160_000);
    } finally {
      core.close();
    }
  });
});
