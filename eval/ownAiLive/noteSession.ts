import type {
  AgentClientId,
  NoteAnswer,
  NoteMode,
  NoteQuestion,
  NoteTurnEvent,
} from "../../src/core/api";
import type { LiveShapeCase, ProgramSpec, PromptLang } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  pressNoteCheck,
  toNoteMode,
} from "./hostTypes";
import { buildAcceptProposalsUpdate, inspectNoteSnapshot } from "./noteInspect";
import { loadStandardCases } from "./shapeRegistry";
import type { AskRecord, CheckCounts, RunRow } from "./table";

export interface NoteSequenceOptions {
  host: LiveCoreHost;
  spec: ProgramSpec;
  docPaths: readonly string[];
  /** For `custom-acp`: the exact command string passed to `setCustomAcpCommand`. */
  customAcpCommand?: string;
  /** Conversation permission mode chosen before the first request (`asks` -> default, `acts` -> auto). */
  mode?: LiveConversationMode;
  timeoutMs: number;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForDocumentsReady(
  host: LiveCoreHost,
  docIds: readonly string[],
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const docs = await host.listDocuments();
    const relevant = docs.filter((d) => docIds.includes(d.id));
    if (relevant.length === docIds.length && relevant.every((d) => d.status === "ready")) {
      return;
    }
    const errored = relevant.find((d) => d.status === "failed" || d.status === "no-text");
    if (errored) {
      throw new Error(`Document ${errored.name} failed indexing (${errored.status})`);
    }
    await delay(100);
  }
  throw new Error("Timed out waiting for test Documents to finish indexing.");
}

function questionLabel(question: NoteQuestion): string {
  const { kind, value } = question.action;
  return value ? `${kind}: ${value}` : kind;
}

function chooseAllowOnce(question: NoteQuestion): NoteAnswer {
  if (question.answers.includes("once")) return "once";
  return question.answers[0] ?? "once";
}

async function runOneNoteTurn(
  host: LiveCoreHost,
  mindId: string,
  pairingId: string,
  conversationId: string | null,
  testCase: LiveShapeCase,
  timeoutMs: number,
  pressesCheck: boolean,
  noteMode?: NoteMode,
): Promise<{
  conversationId: string | null;
  row: RunRow;
}> {
  const startedAt = Date.now();
  let firstWordsSec: number | null = null;
  const asks: AskRecord[] = [];
  const answeredIds = new Set<string>();
  const errors: string[] = [];
  let lastEvent: NoteTurnEvent | null = null;
  let activeTurnId: string | null = null;
  let activeConversationId: string | null = conversationId;

  let resolveDone!: (event: NoteTurnEvent) => void;
  const donePromise = new Promise<NoteTurnEvent>((resolve) => {
    resolveDone = resolve;
  });

  const handleEvent = (event: NoteTurnEvent) => {
    if (activeTurnId && event.turnId !== activeTurnId) return;
    if (!activeTurnId && activeConversationId && event.conversationId !== activeConversationId) {
      return;
    }
    lastEvent = event;
    if (firstWordsSec === null && event.reply.trim().length > 0) {
      firstWordsSec = (Date.now() - startedAt) / 1000;
    }
    for (const q of event.questions) {
      if (answeredIds.has(q.id)) continue;
      answeredIds.add(q.id);
      const answer = chooseAllowOnce(q);
      asks.push({ title: questionLabel(q), answer });
      void host.answerInNote(event.conversationId, q.id, answer).catch((error) => {
        errors.push(`answerInNote: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    if (event.state !== "working") {
      resolveDone(event);
    }
  };

  const unsubscribe = await host.onNoteTurn(handleEvent);
  try {
    // A check shape presses Check where it asks in the conversation, as the window does (#4343);
    // the others, and a check on a program with a background Check, type their request.
    const start =
      testCase.shape === "check" && pressesCheck
        ? await pressNoteCheck(host, mindId, pairingId, {
            ...(conversationId === null && noteMode !== undefined && { mode: noteMode }),
          })
        : await host.askInNote({
            mindId,
            words: testCase.notePrompt,
            pairingId,
            conversationId,
            ...(conversationId === null && noteMode !== undefined ? { mode: noteMode } : {}),
          });
    if (start.kind !== "started") {
      errors.push(
        start.kind === "error"
          ? start.error
          : `askInNote returned kind=${start.kind}${"problem" in start && start.problem ? ` (${String(start.problem)})` : ""}`,
      );
      return {
        conversationId: activeConversationId,
        row: {
          mode: "note",
          lang: testCase.lang,
          shape: testCase.shape,
          label: testCase.label,
          firstWordsSec: null,
          totalSec: (Date.now() - startedAt) / 1000,
          requests: "0",
          noteSummary: testCase.shape === "summary" ? "no" : "—",
          checkCounts: null,
          asks,
          errors,
          replyPreview: "",
        },
      };
    }

    activeConversationId = start.conversationId;
    activeTurnId = start.turnId;

    // Catch a turn that already progressed or finished before the turnId was assigned.
    const now = await host.noteTurnNow(start.conversationId);
    if (now) handleEvent(now);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const outcome = await Promise.race([donePromise, timedOut]);
    clearTimeout(timer);

    if (outcome === "timeout") {
      errors.push(`Timed out after ${(timeoutMs / 1000).toFixed(0)} s`);
    } else {
      lastEvent = outcome;
      if (outcome.state !== "landed") {
        errors.push(`state=${outcome.state}${outcome.problem ? ` (${outcome.problem})` : ""}`);
      } else if (outcome.problem) {
        errors.push(`problem=${outcome.problem}`);
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    unsubscribe();
  }

  const finalEvent = lastEvent as NoteTurnEvent | null;
  const totalSec = (Date.now() - startedAt) / 1000;
  const toolSteps = finalEvent ? finalEvent.steps.length : 0;

  return {
    conversationId: activeConversationId,
    row: {
      mode: "note",
      lang: testCase.lang,
      shape: testCase.shape,
      label: testCase.label,
      firstWordsSec,
      totalSec,
      requests: toolSteps > 0 ? `1 turn / ${toolSteps} steps` : "1 turn",
      noteSummary: "—",
      checkCounts: null,
      asks,
      errors,
      replyPreview: (finalEvent?.reply ?? "").trim().slice(0, 200),
    },
  };
}

export async function runNoteSequence(options: NoteSequenceOptions): Promise<RunRow[]> {
  const { host, spec, docPaths, customAcpCommand, mode, timeoutMs } = options;
  const noteMode = mode ? toNoteMode(mode) : undefined;
  const rows: RunRow[] = [];

  const folderId = await host.createFolder("Northwind Live Eval");
  const docIds = await host.addDocuments([...docPaths]);
  await waitForDocumentsReady(host, docIds, Math.min(timeoutMs, 60_000));
  for (const docId of docIds) {
    await host.assignDocumentGroup(docId, folderId);
  }

  await host.setAgentsEnabled(true);
  if (spec.id === "custom-acp") {
    if (!customAcpCommand) throw new Error("custom-acp requires --command (or --dry-run).");
    await host.setCustomAcpCommand(customAcpCommand);
  } else {
    await host.setOwnAiProgram(spec.id as unknown as AgentClientId, true);
  }

  const langs: PromptLang[] = ["en", "zh"];
  for (const lang of langs) {
    const title = lang === "en" ? "Northwind Q3 2026 Note" : "Northwind 2026 Q3 笔记";
    await host.setLanguage(lang === "en" ? "en" : "zh-CN");
    const mindId = await host.createMind(title, folderId);
    const noteAgents = await host.listNoteAgents(mindId);
    const pairing = noteAgents.find((agent) => String(agent.client) === spec.id);
    if (!pairing) {
      const available =
        noteAgents.map((a) => `${a.name} (${String(a.client)})`).join(", ") || "none";
      throw new Error(
        `Program "${spec.id}" is not available in listNoteAgents(mindId). Available: ${available}. Make sure you are running on a build/branch that includes ${spec.id}.`,
      );
    }

    let conversationId: string | null = null;
    if (noteMode !== undefined && mode !== undefined) {
      await applyVerifiedNoteMode(host, mindId, spec.id, mode, noteMode);
    }
    const standardCases = await loadStandardCases();
    const cases = standardCases.filter((c) => c.lang === lang);
    for (const testCase of cases) {
      const result = await runOneNoteTurn(
        host,
        mindId,
        pairing.id,
        conversationId,
        testCase,
        timeoutMs,
        !spec.sealedCheck,
        noteMode,
      );
      conversationId = result.conversationId;
      const row = result.row;

      if (testCase.shape === "summary" || testCase.shape === "check") {
        let snapshot = await host.readMindSnapshot(mindId);
        if (testCase.shape === "summary" && snapshot) {
          const acceptUpdate = buildAcceptProposalsUpdate(snapshot);
          if (acceptUpdate) {
            await host.applyMindUpdate(mindId, acceptUpdate);
            snapshot = await host.readMindSnapshot(mindId);
          }
        }
        const documents = await host.listDocuments();
        if (snapshot) {
          const inspected = inspectNoteSnapshot(snapshot, documents, folderId);
          if (testCase.shape === "summary") {
            row.noteSummary = inspected.hasSummary ? "yes" : "no";
          } else {
            row.checkCounts = inspected.checkCounts as CheckCounts;
          }
        } else if (testCase.shape === "summary") {
          row.noteSummary = "no";
          row.errors.push("Could not read Note snapshot");
        }
      }

      rows.push(row);
    }
  }

  return rows;
}
