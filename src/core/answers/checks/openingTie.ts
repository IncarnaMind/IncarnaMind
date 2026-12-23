import type * as Y from "yjs";
import type { ClaimCheckAttributes } from "../../api";
import type { CheckShare } from "./judgedOutside";
import { type SentenceFramingParts, splitContextKey } from "./sentenceFraming";
import { updateChecks } from "./sentences";
import { openingDigest } from "./standingDigest";

interface PriorOpeningMark {
  readonly markId: string;
  readonly opening: string;
  readonly scopes: readonly string[];
}

export interface OpeningTieState {
  readonly tied: Set<string>;
  readonly untied: PriorOpeningMark[];
}

/** Stands for opening lines the User deleted after a sentence was drawn: which ones can't be read any more. */
const DELETED_OPENING = "";

const scopesDrawn = (live: readonly string[], drawnOpening: string): readonly string[] =>
  live.length === 0 && drawnOpening !== "" ? [DELETED_OPENING] : live;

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
    const openingsById = new Map<string, string>();
    const remaining: PriorOpeningMark[] = [];
    for (const prior of state.untied) {
      if (prior.scopes.some((scope) => state.tied.has(scope))) {
        openingsById.set(prior.markId, prior.opening);
      } else {
        remaining.push(prior);
      }
    }
    if (openingsById.size === 0) return;
    updateChecks(blocks, new Set(openingsById.keys()), (check) => {
      const opening = openingsById.get(check.id);
      return opening !== undefined && check.judgedWith && check.judgedWith.opening === undefined
        ? { ...check, judgedWith: { ...check.judgedWith, opening } }
        : check;
    });
    state.untied.length = 0;
    state.untied.push(...remaining);
  };

  return {
    stateFor,
    clearRun(runKey: string): void {
      byRun.delete(runKey);
    },
    /** Ties flagged scopes of this report and returns the `n`s whose framing changed since draw. */
    changedOnReport<T extends { readonly element: Y.XmlElement }>(params: {
      readonly state: OpeningTieState;
      readonly matches: readonly {
        readonly sentence: T;
        readonly n: number;
        readonly contextKey: string;
      }[];
      readonly judged: readonly { readonly n: number; readonly opening?: boolean }[];
      readonly isFileCheck: boolean;
      readonly hasKept: boolean;
      readonly liveContextKey: (sentence: T) => string;
      readonly framing: (element: Y.XmlElement) => SentenceFramingParts;
      readonly owned: (sentence: T) => boolean;
    }): Set<number> {
      const { state, matches, judged, isFileCheck, hasKept, liveContextKey, framing, owned } =
        params;
      const flaggedNs = new Set(
        judged.filter((each) => each.opening === true).map((each) => each.n),
      );
      if (!isFileCheck && flaggedNs.size > 0) {
        for (const { sentence, n, contextKey } of matches) {
          if (!flaggedNs.has(n) || !owned(sentence)) continue;
          const { opening } = splitContextKey(contextKey);
          const scopes = scopesDrawn(framing(sentence.element).scopes, opening);
          tieScopes(state, scopes);
          if (scopes.includes(DELETED_OPENING)) {
            tieScopes(
              state,
              state.untied.flatMap((prior) => prior.scopes),
            );
          }
        }
      }
      const changed = new Set<number>();
      if (!hasKept) return changed;
      for (const { sentence, n, contextKey } of matches) {
        if (
          this.framingChanged(
            contextKey,
            liveContextKey(sentence),
            isFileCheck,
            flaggedNs.has(n),
            state,
            () => framing(sentence.element).scopes,
          )
        ) {
          changed.add(n);
        }
      }
      return changed;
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
        readonly each?: { readonly n?: number; readonly opening?: boolean };
        readonly sentence?: { readonly element: Y.XmlElement };
        fullMark?: ClaimCheckAttributes;
      }[],
      framing: (element: Y.XmlElement) => SentenceFramingParts,
      keptMatches?: readonly { readonly n: number; readonly contextKey: string }[],
    ): void {
      const keptByN = keptMatches
        ? new Map(keptMatches.map(({ n, contextKey }) => [n, contextKey]))
        : null;
      for (const item of planned) {
        if (item.each?.opening === true && item.sentence) {
          tieScopes(state, framing(item.sentence.element).scopes);
        }
      }
      for (const item of planned) {
        if (item.kind !== "mark" || !item.sentence || !item.fullMark?.judgedWith?.frame) continue;
        const parts = framing(item.sentence.element);
        const keptKey = item.each?.n !== undefined ? keptByN?.get(item.each.n) : undefined;
        const drawnOpening = keptKey === undefined ? "" : splitContextKey(keptKey).opening;
        const opening = keptKey === undefined ? parts.opening : openingDigest(drawnOpening);
        const scopes = scopesDrawn(parts.scopes, drawnOpening);
        if (isTied(state, scopes)) {
          item.fullMark = {
            ...item.fullMark,
            judgedWith: { ...item.fullMark.judgedWith, opening },
          };
        } else if (scopes.length > 0) {
          state.untied.push({ markId: item.fullMark.id, opening, scopes: [...scopes] });
        }
      }
      retroactivelyTie(blocks, state);
    },
  };
}
