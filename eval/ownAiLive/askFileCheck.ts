/**
 * Shared runner for file Checks on programs without a sealed Check (`checkItem` returns `ask`),
 * such as Antigravity, Gemini CLI, and Cursor: connects the pairing to the file's Folder(s),
 * registers the waiting Check with `askAgent`, and runs one request in a scratch Note's
 * conversation while answering permission asks with Allow once.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentClientId, NoteTurnEvent } from "../../src/core/api";
import { collectJsonlFiles } from "./checkMarkMetrics";
import { CANCEL_GRACE_MS, chooseAllowOnce, delay, waitWithTimeout } from "./checkOne";
import type { LiveProgramId } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";

export type AskFileCheckStatus = "ended" | "time-limit" | "stopped" | "failed";

export interface AskFileCheckResult {
  status: AskFileCheckStatus;
  detail: string | null;
  errors: string[];
}

export interface AskFileCheckOptions {
  host: LiveCoreHost;
  programId: LiveProgramId;
  targetId: string;
  folderId: string;
  scratchTitle: string;
  prompt: string;
  pairingId?: string | null;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}

/** Connects `programId` to `folderIds` for non-sealed file Checks; returns its pairing id. `name` must be unused. */
export async function connectForAskCheck(
  host: LiveCoreHost,
  programId: LiveProgramId,
  folderIds: readonly string[],
  name: string = programId,
): Promise<string | null> {
  if (!host.connectAgent) return null;
  const connected = await host.connectAgent({
    name,
    client: programId as AgentClientId,
    folderIds: [...folderIds],
    propose: true,
  });
  return connected.pairing.id;
}

interface CheckAnswer {
  at: string;
  landed: boolean;
}

async function readLastCheckAnswer(
  runDataDir: string,
  targetId: string,
  sinceIso: string,
): Promise<CheckAnswer | undefined> {
  const answers: CheckAnswer[] = [];
  for (const file of await collectJsonlFiles(join(runDataDir, "request-traces"))) {
    // What follows the last line break is a line the app is still writing.
    for (const line of (await readFile(file, "utf8")).split("\n").slice(0, -1)) {
      if (!line.includes('"tool.end"')) continue;
      const { at = "", data } = JSON.parse(line) as {
        at?: string;
        data?: {
          result?: {
            structuredContent?: {
              mindId?: string;
              task?: string;
              counts?: unknown;
              checked?: unknown;
            };
          };
        };
      };
      const answer = data?.result?.structuredContent;
      if (answer?.mindId !== targetId || at < sinceIso) continue;
      if (answer.checked !== undefined) answers.push({ at, landed: true });
      else if (answer.task !== undefined) answers.push({ at, landed: false });
      else if (answer.counts !== undefined) answers.push({ at, landed: true });
    }
  }
  return answers.sort((one, other) => one.at.localeCompare(other.at)).at(-1);
}

/**
 * Whether the target's Check is done: since `sinceIso`, a Tool gave its counts, or said the Note is
 * checked with nothing left, and none has handed out sentences after that. A program can end its turn with sentences still to report. The app
 * writes its traces after it has answered, so a Check that looks unfinished is read again for up
 * to `maxWaitMs`.
 */
export async function readAskedCheckLanded(
  runDataDir: string,
  targetId: string,
  sinceIso: string,
  maxWaitMs = 5_000,
): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    if ((await readLastCheckAnswer(runDataDir, targetId, sinceIso))?.landed) return true;
    if (Date.now() >= deadline) return false;
    await delay(50);
  }
}

/**
 * Takes up a waiting file Check (`targetId` from `checkItem` returning `ask`) via `askAgent` and
 * one scratch-Note conversation turn, answering asks with Allow once until the turn settles.
 */
export async function runAskFileCheck(options: AskFileCheckOptions): Promise<AskFileCheckResult> {
  const { host, programId, targetId, folderId, scratchTitle, prompt, timeoutMs } = options;
  const errors: string[] = [];
  if (!host.askAgent) {
    const detail = "LiveCoreHost does not expose askAgent (source mode required)";
    return { status: "failed", detail, errors: [detail] };
  }
  const scratchMindId = await host.createMind(scratchTitle, folderId);
  const agents = await host.listNoteAgents(scratchMindId);
  const pairing = options.pairingId
    ? agents.find((a) => a.id === options.pairingId)
    : (agents.find((a) => String(a.client) === programId) ?? agents[0]);
  if (!pairing) {
    const detail = `No hosted agent pairing found for ${programId}`;
    return { status: "failed", detail, errors: [detail] };
  }
  await host.askAgent({
    pairingId: pairing.id,
    mindId: targetId,
    ask: { kind: "check" },
  });
  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
  let requestModel: string | undefined;
  const modelInfo = await host.noteModels(scratchMindId, null);
  if (noteMode !== undefined && options.mode !== undefined) {
    await applyVerifiedNoteMode(host, scratchMindId, programId, options.mode, noteMode, modelInfo);
  }
  if (options.model && programId !== "goose") {
    const matched = modelInfo.models.find(
      (m) => m.value === options.model || m.resolvedModel === options.model,
    );
    if (matched) requestModel = matched.value;
  }

  let activeConversationId: string | null = null;
  let activeTurnId: string | null = null;
  const answeredIds = new Set<string>();
  const buffered: NoteTurnEvent[] = [];
  let resolveDone!: (ev: NoteTurnEvent) => void;
  const donePromise = new Promise<NoteTurnEvent>((resolve) => {
    resolveDone = resolve;
  });

  const answerQuestions = (ev: NoteTurnEvent) => {
    for (const q of ev.questions) {
      if (answeredIds.has(q.id)) continue;
      answeredIds.add(q.id);
      const chosen = chooseAllowOnce(q);
      void host.answerInNote(ev.conversationId, q.id, chosen).catch((err) => {
        errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  };
  const processEv = (ev: NoteTurnEvent) => {
    if (ev.turnId !== activeTurnId) return;
    answerQuestions(ev);
    if (ev.state !== "working") resolveDone(ev);
  };
  const unsub = await host.onNoteTurn((ev) => {
    if (!activeTurnId) {
      if (!activeConversationId || ev.conversationId === activeConversationId) {
        answerQuestions(ev);
      }
      buffered.push(ev);
      return;
    }
    processEv(ev);
  });

  let status: AskFileCheckStatus = "failed";
  let detail: string | null = null;
  try {
    const asked = await host.askInNote({
      mindId: scratchMindId,
      words: prompt,
      pairingId: pairing.id,
      conversationId: null,
      ...(noteMode !== undefined && { mode: noteMode }),
      ...(requestModel && { model: requestModel }),
    });
    if (asked.kind !== "started") {
      status = "failed";
      detail = `askInNote=${asked.kind}`;
      errors.push(detail);
    } else {
      activeConversationId = asked.conversationId;
      activeTurnId = asked.turnId;
      for (const ev of buffered) processEv(ev);
      buffered.length = 0;
      const nowEv = await host.noteTurnNow(asked.conversationId);
      if (nowEv) processEv(nowEv);
      const waited = await waitWithTimeout(donePromise, timeoutMs);
      if (waited.status === "timeout") {
        status = "time-limit";
        detail = `eval timeout after ${Math.round(timeoutMs / 1000)}s`;
        await host.stopInNote(asked.conversationId).catch(() => undefined);
        await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
      } else if (waited.value.state === "landed") {
        status = "ended";
        detail = null;
      } else if (waited.value.problem === "timeout") {
        status = "time-limit";
        detail = "conversation run time limit";
      } else if (waited.value.state === "stopped") {
        status = "stopped";
        detail = waited.value.problem;
      } else {
        status = "failed";
        detail = `${waited.value.state}: ${waited.value.problem ?? "unknown"}`;
        errors.push(`ACP file check failed: ${detail}`);
      }
    }
  } finally {
    unsub();
  }
  return { status, detail, errors };
}
