import type * as Y from "yjs";
import type { ClaimCheckAttributes } from "../../api";
import type { CheckShare } from "./judgedOutside";
import { type SentenceFramingParts, splitContextKey } from "./sentenceFraming";
import { updateCheck } from "./sentences";

interface PriorOpeningMark {
  readonly markId: string;
  readonly opening: string;
  readonly scopes: readonly string[];
}

export interface OpeningTieState {
  readonly tied: Set<string>;
  readonly untied: PriorOpeningMark[];
}

const emptyState = (): OpeningTieState => ({ tied: new Set(), untied: [] });

/**
 * Tracks per-check opening-line ties across pages of a Note check (#4873): keyed by `CheckShare`
 * for conversation and background checks (including multi-session runs), and by `runKey` for
 * direct checks from a connected outside AI.
 */
export function createOpeningTies() {
  const byShare = new WeakMap<CheckShare, OpeningTieState>();
  const byRun = new Map<string, OpeningTieState>();

  const stateFor = (share: CheckShare | undefined, runKey: string): OpeningTieState => {
    if (share) {
      let existing = byShare.get(share);
      if (!existing) {
        existing = emptyState();
        byShare.set(share, existing);
      }
      return existing;
    }
    let existing = byRun.get(runKey);
    if (!existing) {
      if (byRun.size >= 200) {
        const oldest = byRun.keys().next().value;
        if (oldest !== undefined) byRun.delete(oldest);
      }
      existing = emptyState();
      byRun.set(runKey, existing);
    }
    return existing;
  };

  const tieScopes = (state: OpeningTieState, scopes: readonly string[]): void => {
    for (const scope of scopes) state.tied.add(scope);
  };

  const isTied = (state: OpeningTieState, scopes: readonly string[]): boolean =>
    scopes.some((scope) => state.tied.has(scope));

  const retroactivelyTie = (blocks: Y.XmlFragment, state: OpeningTieState): void => {
    if (state.tied.size === 0 || state.untied.length === 0) return;
    const remaining: PriorOpeningMark[] = [];
    for (const prior of state.untied) {
      if (prior.scopes.some((scope) => state.tied.has(scope))) {
        updateCheck(blocks, prior.markId, (check) =>
          check.judgedWith && check.judgedWith.opening === undefined
            ? { ...check, judgedWith: { ...check.judgedWith, opening: prior.opening } }
            : check,
        );
      } else {
        remaining.push(prior);
      }
    }
    state.untied.length = 0;
    state.untied.push(...remaining);
  };

  return {
    stateFor,
    clearRun(runKey: string): void {
      byRun.delete(runKey);
    },
    /** Whether a sentence's framing changed since draw; ignores opening edits unless tied (#4873). */
    framingChanged(
      keptKey: string,
      liveKey: string,
      isFileCheck: boolean,
      reportedOpening: boolean,
      state: OpeningTieState,
      readLiveScopes: () => readonly string[],
    ): boolean {
      if (keptKey === liveKey) return false;
      if (isFileCheck) return true;
      const before = splitContextKey(keptKey);
      const after = splitContextKey(liveKey);
      if (before.structural !== after.structural) return true;
      if (reportedOpening) return true;
      const liveScopes = readLiveScopes();
      if (isTied(state, liveScopes)) return true;
      return liveScopes.length === 0 && before.opening !== "" && state.tied.size > 0;
    },
    /** Applies current-batch opening flags, enriches marks to write, and ties earlier untied marks. */
    applyPlanned(
      blocks: Y.XmlFragment,
      state: OpeningTieState,
      planned: readonly {
        readonly kind: string;
        readonly each?: { readonly opening?: boolean };
        readonly sentence?: { readonly element: Y.XmlElement };
        fullMark?: ClaimCheckAttributes;
      }[],
      framing: (element: Y.XmlElement) => SentenceFramingParts,
    ): void {
      for (const item of planned) {
        if (item.kind === "mark" && item.each?.opening === true && item.sentence) {
          tieScopes(state, framing(item.sentence.element).scopes);
        }
      }
      for (const item of planned) {
        if (item.kind !== "mark" || !item.sentence || !item.fullMark?.judgedWith?.frame) continue;
        const parts = framing(item.sentence.element);
        if (isTied(state, parts.scopes)) {
          item.fullMark = {
            ...item.fullMark,
            judgedWith: { ...item.fullMark.judgedWith, opening: parts.opening },
          };
        } else if (parts.scopes.length > 0) {
          state.untied.push({
            markId: item.fullMark.id,
            opening: parts.opening,
            scopes: [...parts.scopes],
          });
        }
      }
      retroactivelyTie(blocks, state);
    },
  };
}
