import type * as Y from "yjs";
import { translate } from "../../../shared/i18n";
import { readMindCheck, writeMindCheck } from "../../../shared/mindCheck";
import type { RunGrant, SingleSentenceCheckScope } from "../../agents/askedChecks";
import type { AgentPairing, ClaimCheckFailure, OwnAiCheckProblem } from "../../api";
import type { Language } from "../../language";
import {
  narrowOf,
  narrowRulesNote,
  type OwnAiNarrowOutcome,
  type OwnAiNarrowRunner,
} from "./narrowCheck";

/** Runs a narrowed single-sentence check on sealed CLI, else ACP conversation, else hands off askable AI (#4278). */
export async function dispatchNarrowOwnAiCheck(
  input: Parameters<OwnAiNarrowRunner>[0],
  sealedRunner: { checkNarrowed: OwnAiNarrowRunner },
  acpRunner: { checkNarrowed: OwnAiNarrowRunner } | null | undefined,
  askable: (mindId: string) => readonly AgentPairing[],
): Promise<OwnAiNarrowOutcome> {
  const sealed = await sealedRunner.checkNarrowed(input);
  if (sealed.kind !== "no-own-ai" && !(sealed.kind === "problem" && sealed.problem === "missing")) {
    return sealed;
  }
  if (acpRunner) {
    const acp = await acpRunner.checkNarrowed(input);
    if (acp.kind !== "no-own-ai") return acp;
  }
  if (sealed.kind === "problem") return sealed;
  const fallback = askable(input.mindId)[0];
  return fallback ? { kind: "problem", pairing: fallback, problem: "check-unsupported" } : sealed;
}

export function failureForOwnAiProblem(
  problem: OwnAiCheckProblem | null,
  agentName: string | null,
): { reason: ClaimCheckFailure; detail: string | null } {
  if (problem === "plan-limit") return { reason: "plan-limit", detail: agentName };
  if (problem === "billing") return { reason: "out-of-credit", detail: null };
  if (problem === "signed-out") return { reason: "signed-out", detail: agentName };
  if (problem === "timeout") return { reason: "timed-out", detail: "900" };
  if (problem === "beyond-reach") return { reason: "beyond-reach", detail: agentName };
  if (problem === "local-mode") return { reason: "local-mode", detail: null };
  return { reason: "failed", detail: null };
}

export const CHECK_ANYWAY_REFUSAL_LINE =
  "The User pressed Check anyway on this sentence and asked for a check against the Documents; report one of: supported, contradicted, overstated, partly supported, or not found.";

export function appendCheckAnywayWorkings(
  workings: { n: number; problem: string }[],
  refused: readonly number[] | undefined,
): void {
  for (const n of refused ?? []) workings.push({ n, problem: CHECK_ANYWAY_REFUSAL_LINE });
}

export function withNarrowRules(base: string, grant: RunGrant | undefined): string {
  const note = narrowRulesNote(narrowOf(grant));
  return note ? `${base}\n${note}` : base;
}

export function createCheckAnywayTracker() {
  const refusedByRun = new Map<string, Set<string>>();
  return {
    classify<T extends { verdict: string; explanation?: string | null }>(
      runKey: string,
      sentenceId: string,
      entry: T,
      always: boolean,
      narrow: SingleSentenceCheckScope | undefined,
      language: Language | null = null,
    ): { kind: "refuse"; checkAnyway: boolean } | { kind: "unmark" } | { kind: "judge"; entry: T } {
      if (narrow?.part && (entry.verdict === "nothing-to-check" || entry.verdict === "own-view")) {
        let set = refusedByRun.get(runKey);
        if (set?.has(sentenceId)) {
          set.delete(sentenceId);
          if (set.size === 0) refusedByRun.delete(runKey);
          return {
            kind: "judge",
            entry: {
              ...entry,
              verdict: "not-found",
              explanation: translate(language ?? "en", "claim.checkAnyway.notFoundFallback"),
            },
          };
        }
        if (!set) {
          if (refusedByRun.size >= 200) {
            const oldest = refusedByRun.keys().next().value;
            if (oldest !== undefined) refusedByRun.delete(oldest);
          }
          set = new Set();
          refusedByRun.set(runKey, set);
        }
        set.add(sentenceId);
        return { kind: "refuse", checkAnyway: true };
      }
      refusedByRun.get(runKey)?.delete(sentenceId);
      if (entry.verdict === "nothing-to-check") {
        return always ? { kind: "refuse", checkAnyway: false } : { kind: "unmark" };
      }
      return { kind: "judge", entry };
    },
  };
}

export function updateOutsideMindCheck(
  settings: Y.Map<unknown>,
  input: {
    narrow?: SingleSentenceCheckScope;
    taskKeys?: ReadonlySet<string>;
    fileCheck: boolean;
    at: string;
    sentences: number;
    skipped: ReadonlySet<string>;
    keys: ReadonlySet<string>;
    pendingUnmarkedKeys: ReadonlySet<string>;
    unsettledTaskKeys: readonly string[];
    taskBlockIds: ReadonlySet<string>;
    unsettledTaskBlockIds: ReadonlySet<string>;
    uncoveredAiBlockIds: ReadonlySet<string>;
    remainingUnmarkedBlockIds: ReadonlySet<string>;
    uncoveredAiOwnBlockIds: Iterable<string>;
  },
): void {
  const previous = readMindCheck(settings);
  if (input.narrow) {
    const nextSkipped = new Set(previous?.skipped ?? []);
    let changed = false;
    for (const key of input.taskKeys ?? []) {
      if (input.skipped.has(key)) {
        if (!nextSkipped.has(key)) {
          nextSkipped.add(key);
          changed = true;
        }
      } else if (nextSkipped.delete(key)) {
        changed = true;
      }
    }
    if (!changed) return;
    writeMindCheck(settings, {
      at: previous?.at ?? input.at,
      sentences: previous?.sentences ?? input.sentences,
      stop: previous?.stop ?? null,
      skipped: [...nextSkipped].filter((key) => input.keys.has(key)),
      unexamined: (previous?.unexamined ?? []).filter((key) => input.keys.has(key)),
      ...(previous?.unchecked && { unchecked: previous.unchecked }),
      ...(previous?.uncheckedBlocks && { uncheckedBlocks: previous.uncheckedBlocks }),
      ...(previous?.referenceEntries && { referenceEntries: previous.referenceEntries }),
    });
    return;
  }
  const unchecked = input.fileCheck
    ? []
    : [
        ...new Set([
          ...(previous?.unchecked ?? []).filter((key) => input.pendingUnmarkedKeys.has(key)),
          ...input.unsettledTaskKeys,
        ]),
      ];
  const uncheckedBlocks = input.fileCheck
    ? []
    : [
        ...new Set([
          ...(previous?.uncheckedBlocks ?? []).filter((id) =>
            input.taskBlockIds.has(id)
              ? input.unsettledTaskBlockIds.has(id) || input.uncoveredAiBlockIds.has(id)
              : input.remainingUnmarkedBlockIds.has(id),
          ),
          ...(previous === null || previous.stop !== null ? input.uncoveredAiOwnBlockIds : []),
        ]),
      ];
  writeMindCheck(settings, {
    at: input.at,
    sentences: input.sentences,
    stop: null,
    skipped: [...input.skipped].filter((key) => input.keys.has(key)),
    unexamined: (previous?.unexamined ?? []).filter((key) => input.keys.has(key)),
    ...(unchecked.length > 0 && { unchecked }),
    ...(uncheckedBlocks.length > 0 && { uncheckedBlocks }),
    ...(previous?.referenceEntries && { referenceEntries: previous.referenceEntries }),
  });
}
