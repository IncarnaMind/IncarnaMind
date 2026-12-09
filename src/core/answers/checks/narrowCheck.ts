import { randomUUID } from "node:crypto";
import type * as Y from "yjs";
import { recordCheckRead } from "../../../shared/checkRead";
import type {
  NarrowCheckTarget,
  RunGrant,
  SingleSentenceCheckScope,
} from "../../agents/askedChecks";
import type {
  CheckSentencesResult,
  ClaimCheckAction,
  ClaimCheckAttributes,
  ClaimCheckFailure,
  ClaimCheckScope,
  OwnAiCheckProblem,
  UnreadFile,
  WaitingSentences,
} from "../../api";
import type { MindContent } from "../../mindContent";
import { markedSentences, markSentence, type SelectedSentence } from "./sentences";

export {
  appendCheckAnywayWorkings,
  CHECK_ANYWAY_REFUSAL_LINE,
  createCheckAnywayTracker,
  updateOutsideMindCheck,
  withNarrowRules,
} from "./checkAnywayPolicy";
export type { SingleSentenceCheckScope };

export type OwnAiNarrowOutcome =
  | { kind: "no-own-ai" }
  | { kind: "running" }
  | { kind: "local-mode" }
  | { kind: "stopped" }
  | { kind: "done"; landed: boolean; problem: OwnAiCheckProblem | null };

export type OwnAiNarrowRunner = (input: {
  mindId: string;
  narrow: SingleSentenceCheckScope;
  signal: AbortSignal;
  onReady(agentName: string): boolean;
}) => Promise<OwnAiNarrowOutcome>;

export const narrowOf = (grant: RunGrant | undefined): SingleSentenceCheckScope | undefined =>
  grant?.kind === "check" || grant?.kind === "conversation" ? grant.narrow : undefined;

/** Matches a Note line against the target sentence(s) of a narrowed single-sentence check (#4265). */
export function findNarrowTarget(
  sentence: { blockId: string; occurrence: number; text: string },
  narrow: SingleSentenceCheckScope,
): NarrowCheckTarget | undefined {
  return narrow.targets.find(
    (each) =>
      each.blockId === sentence.blockId &&
      each.occurrence === sentence.occurrence &&
      each.text === sentence.text,
  );
}

export function narrowPendingId(
  sentence: { blockId: string; occurrence: number; text: string },
  narrow: SingleSentenceCheckScope | undefined,
): string {
  return (narrow && findNarrowTarget(sentence, narrow)?.pendingId) ?? randomUUID();
}

export function narrowLinesOf<T extends { blockId: string; occurrence: number; text: string }>(
  lines: readonly T[],
  narrow: SingleSentenceCheckScope,
): T[] {
  return lines.filter((each) => findNarrowTarget(each, narrow) !== undefined);
}

export function isNarrowLine(
  sentence: { blockId: string; occurrence: number; text: string },
  narrow: SingleSentenceCheckScope | undefined,
): boolean {
  return !narrow || findNarrowTarget(sentence, narrow) !== undefined;
}

export function isLineSkipped(
  sentence: {
    always: boolean;
    inWorkbookCell: boolean;
    blockId: string;
    occurrence: number;
    text: string;
    key: string;
  },
  skipped: ReadonlySet<string>,
  resolvedBasis?: { isSkipped(blockId: string, occurrence: number, text: string): boolean },
): boolean {
  if (sentence.always) return false;
  if (sentence.inWorkbookCell && resolvedBasis) {
    return resolvedBasis.isSkipped(sentence.blockId, sentence.occurrence, sentence.text);
  }
  return skipped.has(sentence.key);
}

export function recordOutsideCheckRead(
  blocks: Y.XmlFragment,
  request: string,
  sessionReadIds: readonly string[] | null | undefined,
): void {
  if (!blocks.doc || sessionReadIds == null) return;
  const liveOutsideRequests = new Set(
    markedSentences(blocks)
      .filter(({ check }) => check.outside === true && check.providerId === null)
      .map(({ check }) => check.request),
  );
  recordCheckRead(blocks.doc, request, sessionReadIds, liveOutsideRequests);
}

/** Appends single-sentence check instructions to the standard `how` rules when needed (#4265). */
export function narrowRulesNote(narrow: SingleSentenceCheckScope | undefined): string {
  if (!narrow) return "";
  const lines: string[] = [];
  if (narrow.allDocuments) {
    lines.push(
      "The User asked to search all Documents in the Library for this sentence, not only the Note's Folder.",
    );
  }
  if (narrow.part) {
    lines.push(
      'The User pressed Check anyway on this sentence: judge it whole against the Documents (for example supported, contradicted, overstated, partly supported, or not found) rather than leaving it out as "own view" or "nothing to check".',
    );
  }
  return lines.join("\n");
}

function failureForOwnAiProblem(problem: OwnAiCheckProblem | null): ClaimCheckFailure {
  if (problem === "plan-limit" || problem === "billing") return "plan-limit";
  if (problem === "timeout") return "timed-out";
  if (problem === "beyond-reach") return "outside-scope";
  return "failed";
}

export interface OwnAiCheckSentencesDeps {
  content: Pick<MindContent, "read" | "edit">;
  input: {
    mindId: string;
    requestId: string;
    action: ClaimCheckAction;
    allDocuments: boolean;
    part?: { id: string; span: { start: number; end: number } };
  };
  scope: ClaimCheckScope;
  unread: readonly UnreadFile[];
  signal: AbortSignal;
  select(
    blocks: Y.XmlFragment,
  ):
    | { ok: true; sentences: SelectedSentence[]; waiting: WaitingSentences }
    | { ok: false; reason: "nothing" };
  ownerOf(
    blocks: Y.XmlFragment,
  ): { sentence: SelectedSentence; check?: ClaimCheckAttributes } | null;
  removeOpinion(blocks: Y.XmlFragment, id: string): void;
  recordOpinions(blocks: Y.XmlFragment): void;
  recordUnread(blocks: Y.XmlFragment, requestId: string, unread: readonly UnreadFile[]): void;
  framingOf(element: Y.XmlElement): string;
  settleChecking(mindId: string, requestId: string): void;
  failChecking(blocks: Y.XmlFragment, id: string, reason: ClaimCheckFailure, at: string): boolean;
  retainEvidence(mindId: string): void;
  now(): Date;
  run: OwnAiNarrowRunner;
  fallback: CheckSentencesResult;
}

export async function runNarrowCheckOnOwnAi(
  deps: OwnAiCheckSentencesDeps,
): Promise<CheckSentencesResult> {
  const { mindId, requestId, action, allDocuments, part } = deps.input;
  const { signal } = deps;
  const targets: NarrowCheckTarget[] = [];
  let waiting: WaitingSentences | undefined;
  let emptyOutcome: CheckSentencesResult | null = null;

  const markPending = (agentName: string): boolean => {
    if (signal.aborted) return false;
    const startedAt = deps.now().toISOString();
    const added = deps.content.edit(mindId, (blocks) => {
      const read = deps.select(blocks);
      if (!read.ok) return { count: 0, waiting: undefined as WaitingSentences | undefined };
      const owner = deps.ownerOf(blocks);
      const written: NarrowCheckTarget[] = [];
      for (const sentence of read.sentences) {
        if (
          owner &&
          !(
            owner.sentence.element === sentence.element &&
            owner.sentence.from === sentence.from &&
            owner.sentence.to === sentence.to
          )
        ) {
          continue;
        }
        const pendingId = part?.id ?? randomUUID();
        const check: ClaimCheckAttributes = {
          id: pendingId,
          request: requestId,
          action,
          state: "checking",
          reason: null,
          detail: null,
          providerId: null,
          modelId: agentName,
          text: sentence.text,
          evidence: null,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: owner?.check?.scope ?? deps.scope,
          versions: [],
          excluded: [],
          checkedAt: startedAt,
          outside: true,
          judgedWith: { framing: deps.framingOf(sentence.element) },
        };
        markSentence(sentence.element, sentence.from, sentence.to, check);
        if (part) deps.removeOpinion(blocks, part.id);
        written.push({
          blockId: sentence.blockId,
          occurrence: sentence.occurrence,
          text: sentence.text,
          pendingId,
        });
      }
      deps.recordOpinions(blocks);
      if (written.length > 0) deps.recordUnread(blocks, requestId, deps.unread);
      targets.push(...written);
      return { count: written.length, waiting: read.waiting };
    });
    waiting = added.waiting;
    if (added.count === 0) {
      emptyOutcome =
        waiting && waiting.sentences.length > 0
          ? { kind: "waiting", waiting }
          : { kind: "nothing" };
      return false;
    }
    return true;
  };

  const narrow: SingleSentenceCheckScope = {
    targets,
    allDocuments,
    ...(part && { part }),
  };

  const outcome = await deps.run({ mindId, narrow, signal, onReady: markPending });
  if (emptyOutcome) return emptyOutcome;
  if (outcome.kind === "no-own-ai") return deps.fallback;
  if (outcome.kind === "running") return { kind: "cancelled" };
  if (outcome.kind === "local-mode") return { kind: "local-mode" };
  if (outcome.kind === "stopped" || signal.aborted) {
    deps.settleChecking(mindId, requestId);
    return { kind: "cancelled" };
  }

  const pendingIds = new Set(targets.map((each) => each.pendingId));
  const at = deps.now().toISOString();
  const reason = failureForOwnAiProblem(outcome.problem);
  let checked = 0;
  let updated = false;
  deps.content.edit(mindId, (blocks) => {
    for (const { check } of markedSentences(blocks)) {
      if (!pendingIds.has(check.id)) continue;
      if (check.state === "checking") {
        if (deps.failChecking(blocks, check.id, reason, at)) updated = true;
      } else if (check.state !== "not-checked") {
        checked += 1;
      }
    }
  });
  if (updated) deps.retainEvidence(mindId);
  return {
    kind: "checked",
    sentences: targets.length,
    checked,
    smallModel: false,
    ...(waiting && waiting.sentences.length > 0 && { waiting }),
  };
}
