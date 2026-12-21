import { mindScopeIn } from "../../shared/mindScope";
import {
  type RedlineChangeCheck,
  redlineChecksInSettings,
  redlineInSettings,
  setRedlineChecks,
} from "../../shared/redline";
import { folderScope, oneFolderOf } from "../../shared/searchScope";
import type {
  ChatModelChoice,
  CheckedDocument,
  CheckRedlineResult,
  CitationAttributes,
  ClaimCheckResult,
  SearchScope,
} from "../api";
import { ChatNotReadyError, InvalidInputError, isRecord, LocalModeError } from "../errors";
import type { MindContent } from "../mindContent";
import { parseMindId } from "../minds";
import { runItems } from "../runs/stop";
import { realTimers } from "../sources/pace";
import { redlineTargetSentences } from "./targetSentences";

const CLOUD_CLAIMS_AT_ONCE = 6;

export interface RedlineCheckerDeps {
  content: Pick<MindContent, "read" | "edit" | "readSettings">;
  requireMind(mindId: string): void;
  mindFolder(mindId: string): string | null;
  searchedScope(scope: SearchScope | null, mindId: string): SearchScope | null;
  scopeDocuments(scope: SearchScope | null, mindId: string): readonly string[] | null;
  searchableCount(documentIds: readonly string[] | null): number;
  isCloudModel(model?: ChatModelChoice): Promise<boolean>;
  checkClaim(input: unknown, signal?: AbortSignal): Promise<ClaimCheckResult>;
  now(): Date;
}

function citationFrom(result: ClaimCheckResult): CitationAttributes | null {
  const ev = result.evidence;
  if (!ev) return null;
  return {
    passageId: ev.passageId,
    documentId: ev.documentId,
    documentName: ev.documentName,
    contentHash: ev.contentHash,
    pageFrom: ev.pageFrom,
    pageTo: ev.pageTo,
    quote: ev.quote,
    check: ev.check,
    checkReason: ev.checkReason,
    location: ev.location,
  };
}

function toChangeCheck(
  changeId: string,
  claim: string,
  result: ClaimCheckResult,
  checkedAt: string,
): RedlineChangeCheck {
  if (result.verdict === "not-checked") {
    return {
      changeId,
      claim,
      verdict: "not-checked",
      says: result.detail,
      evidence: citationFrom(result),
      reason: result.reason,
      checkedAt,
    };
  }
  return {
    changeId,
    claim,
    verdict: result.verdict,
    says: result.says,
    evidence: citationFrom(result),
    reason: null,
    checkedAt,
  };
}

/** Excluded Document & hashes for a redline Note so the reviewed Document is never evidence. */
export function redlineCheckedDocument(
  content: Pick<MindContent, "readSettings">,
  mindId: string,
): CheckedDocument | null {
  try {
    const info = content.readSettings(mindId, redlineInSettings);
    if (!info) return null;
    return {
      documentIds: [info.documentId],
      contentHashes: [...new Set([info.earlierHash, info.currentHash])],
    };
  } catch {
    return null;
  }
}

export function createRedlineChecker(deps: RedlineCheckerDeps) {
  const running = new Map<string, { mindId: string; stop: AbortController }>();

  return {
    cancel(requestId: string): void {
      running.get(requestId)?.stop.abort();
    },

    stopAll(): void {
      for (const entry of running.values()) entry.stop.abort();
    },

    settleStale(mindId: string): void {
      const live = new Set(
        [...running].filter(([, entry]) => entry.mindId === mindId).map(([id]) => id),
      );
      const state = deps.content.readSettings(mindId, redlineChecksInSettings);
      if (state.checking && !live.has(state.checking.requestId)) {
        deps.content.edit(mindId, (blocks) => {
          if (blocks.doc) setRedlineChecks(blocks.doc, { ...state, checking: null });
        });
      }
    },

    async checkRedlineChanges(input: unknown): Promise<CheckRedlineResult> {
      if (!isRecord(input) || typeof input.requestId !== "string" || input.requestId === "") {
        throw new InvalidInputError("checkRedlineChanges expects a requestId.");
      }
      const { requestId } = input;
      const mindId = parseMindId(input.mindId);
      deps.requireMind(mindId);
      if (running.has(requestId)) {
        throw new InvalidInputError(`The check ${requestId} is already running.`);
      }
      const model = isRecord(input.model) ? (input.model as unknown as ChatModelChoice) : undefined;
      const info = deps.content.readSettings(mindId, redlineInSettings);
      if (!info) throw new InvalidInputError("This Note is not a Word version redline.");

      const ownFolder = deps.mindFolder(mindId);
      const chosen = deps.content.readSettings(mindId, mindScopeIn);
      const wanted = deps.searchedScope(chosen ?? folderScope(ownFolder), mindId);
      const resolved = deps.scopeDocuments(wanted, mindId);
      const excluded: CheckedDocument = {
        documentIds: [info.documentId],
        contentHashes: [...new Set([info.earlierHash, info.currentHash])],
        ownNoteMindIds: [mindId],
      };
      const remainingIds =
        resolved === null ? null : resolved.filter((id) => id !== info.documentId);
      if (deps.searchableCount(remainingIds) === 0) {
        return { kind: "no-documents", folderId: oneFolderOf(wanted) };
      }

      const targets = deps.content.read(mindId, redlineTargetSentences);
      if (targets.length === 0) {
        deps.content.edit(mindId, (blocks) => {
          if (blocks.doc) {
            setRedlineChecks(blocks.doc, { checking: null, checked: true, results: {} });
          }
        });
        return { kind: "nothing" };
      }

      const stop = new AbortController();
      running.set(requestId, { mindId, stop });
      let done = 0;
      let checked = 0;
      const results: Record<string, RedlineChangeCheck> = {};
      const writeState = (
        checking: { requestId: string; done: number; total: number } | null,
        finished: boolean,
      ) => {
        deps.content.edit(mindId, (blocks) => {
          if (!blocks.doc) return;
          setRedlineChecks(blocks.doc, { checking, checked: finished, results: { ...results } });
        });
      };

      writeState({ requestId, done: 0, total: targets.length }, false);
      let firstError: unknown = null;
      try {
        const cloud = await deps.isCloudModel(model).catch(() => false);
        const concurrency = cloud ? CLOUD_CLAIMS_AT_ONCE : 1;
        await runItems(
          targets,
          async (target): Promise<ClaimCheckResult | null> => {
            if (stop.signal.aborted) return null;
            try {
              return await deps.checkClaim(
                {
                  claim: target.claim,
                  context: target.context,
                  mindId,
                  ...(wanted && { scope: wanted }),
                  checked: excluded,
                  ...(model && { model }),
                },
                stop.signal,
              );
            } catch (error) {
              if (error instanceof ChatNotReadyError || error instanceof LocalModeError) {
                firstError ??= error;
                stop.abort();
                return null;
              }
              if (stop.signal.aborted) return null;
              return {
                verdict: "not-checked",
                reason: "failed",
                detail: error instanceof Error ? error.message : String(error),
                versions: [],
                excluded: [],
              };
            }
          },
          {
            concurrency,
            signal: stop.signal,
            wait: (ms, sig) => realTimers.sleep(ms, sig ?? stop.signal).catch(() => undefined),
            now: realTimers.now,
            onOutcome(target, outcome) {
              if (outcome.status !== "done" || outcome.value === null) return;
              done++;
              const at = deps.now().toISOString();
              if (outcome.value.verdict !== "not-checked") checked++;
              for (const changeId of target.changeIds) {
                results[changeId] = toChangeCheck(changeId, target.claim, outcome.value, at);
              }
              writeState({ requestId, done, total: targets.length }, false);
            },
          },
        );
        if (firstError instanceof ChatNotReadyError) {
          return { kind: "not-ready", readiness: firstError.readiness };
        }
        if (firstError instanceof LocalModeError) return { kind: "local-mode" };
        if (stop.signal.aborted) return { kind: "cancelled" };
        return { kind: "checked", checked, total: targets.length };
      } finally {
        running.delete(requestId);
        const current = deps.content.readSettings(mindId, redlineChecksInSettings);
        if (current.checking?.requestId === requestId) {
          writeState(null, !stop.signal.aborted && firstError === null);
        }
      }
    },
  };
}
