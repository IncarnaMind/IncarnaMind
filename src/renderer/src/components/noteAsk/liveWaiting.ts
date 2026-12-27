/**
 * Live waiting-change counts for the line above the Note's Ask box (`NoteAskPill`): tracks what
 * proposals are really open in the current Note (via the editor's live Yjs state) and in any other
 * Note (via `useWaitingChanges`), so Accept, Reject, Undo, decisions in another window, and
 * restarts all stay in sync.
 */
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import { useMemo } from "react";
import type { NoteTurn, NoteTurnChange } from "../../../../core/api";
import { pendingIn } from "../../editor/proposalReview";
import { useWaitingChanges } from "../../mindChanges";
import { type NoteAsk, type StoredTurnAsk, useNoteTrails } from "../../ownAiInNote";

export interface LiveWaitingEntry {
  mindId: string;
  title: string;
  count: number;
  here: boolean;
}

export interface LiveTurnWaiting {
  /** Whether the turn left waiting changes anywhere when it ended. */
  hadWaiting: boolean;
  /** Live open waiting entries (count > 0), including the current Note when open. */
  open: readonly LiveWaitingEntry[];
  /** Live open waiting count in the current Note (`mindId`). */
  hereOpen: number;
  /** Total live open waiting count across all Notes the turn left changes in. */
  totalOpen: number;
  /** True when the turn was waiting-only and every waiting change is now decided. */
  allDecided: boolean;
}

interface WaitingSource {
  mindId: string;
  title: string;
  fallback: number;
  requests: readonly string[];
}

function waitingSourcesOf(
  ask: NoteAsk | undefined,
  cards: readonly NoteTurnChange[] | undefined,
): WaitingSource[] {
  if (!ask) return [];
  const byMind = new Map<string, WaitingSource>();
  for (const card of cards ?? []) {
    if (!card.mindId) continue;
    const baseChanged = Math.max(0, card.changed - (card.accepted ?? 0));
    const hasBaseLanded =
      baseChanged > 0 ||
      card.added > 0 ||
      card.removed > 0 ||
      card.tablesAdded > 0 ||
      card.tablesRemoved > 0;
    const reqs = card.waitingRequests ?? (hasBaseLanded ? [] : card.requests);
    if (card.waiting > 0 || reqs.length > 0) {
      byMind.set(card.mindId, {
        mindId: card.mindId,
        title: card.title,
        fallback: card.waiting,
        requests: reqs.length > 0 ? reqs : card.requests,
      });
    }
  }
  for (const each of ask.waiting) {
    if (!each.mindId || byMind.has(each.mindId)) continue;
    byMind.set(each.mindId, {
      mindId: each.mindId,
      title: each.title,
      fallback: each.count,
      requests: [],
    });
  }
  return [...byMind.values()];
}

export function useLiveTurnWaiting(
  ask: NoteAsk | undefined,
  mindId: string,
  editor: Editor,
  turn?: NoteTurn | StoredTurnAsk,
): LiveTurnWaiting {
  const turnId = ask?.turnId ?? null;
  const trailCards = useNoteTrails((state) =>
    turnId ? state.byTurn[turnId]?.noteChanges : undefined,
  );
  const cards =
    turn && "noteChanges" in turn && turn.noteChanges && turn.noteChanges.length > 0
      ? turn.noteChanges
      : trailCards;
  const sources = useMemo(() => waitingSourcesOf(ask, cards), [ask, cards]);
  const hereSource = sources.find((each) => each.mindId === mindId);
  const otherSources = useMemo(
    () => sources.filter((each) => each.mindId !== mindId),
    [sources, mindId],
  );

  const herePending = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (!hereSource) return 0;
      if (hereSource.requests.length === 0) return hereSource.fallback;
      const items = pendingIn(current.state).filter((each) => !each.theirs);
      return items.filter((each) => hereSource.requests.includes(each.request)).length;
    },
  });

  const watchableOthers = useMemo(
    () => otherSources.filter((each) => each.requests.length > 0),
    [otherSources],
  );
  const watchRows = useMemo(
    () => watchableOthers.map((each) => ({ mindId: each.mindId, requests: each.requests })),
    [watchableOthers],
  );
  const watched = useWaitingChanges(watchRows);
  const watchedByMind = new Map(watchableOthers.map((each, i) => [each.mindId, watched[i]]));

  const open: LiveWaitingEntry[] = [];
  if (hereSource && herePending > 0) {
    open.push({ mindId, title: hereSource.title, count: herePending, here: true });
  }
  for (const source of otherSources) {
    const live = source.requests.length > 0 ? watchedByMind.get(source.mindId) : undefined;
    const count =
      source.requests.length === 0
        ? source.fallback
        : live?.count === "gone"
          ? 0
          : typeof live?.count === "number"
            ? live.count
            : source.fallback;
    if (count > 0) {
      open.push({ mindId: source.mindId, title: source.title, count, here: false });
    }
  }

  const hadWaiting = sources.length > 0;
  const hereOpen = hereSource ? herePending : 0;
  const totalOpen = open.reduce((sum, each) => sum + each.count, 0);
  const allDecided =
    Boolean(ask) &&
    ask?.state === "landed" &&
    hadWaiting &&
    totalOpen === 0 &&
    (ask?.changed ?? 0) === 0 &&
    (ask?.made.length ?? 0) === 0 &&
    ask?.problem === null &&
    !ask?.endedAtAsk;

  return { hadWaiting, open, hereOpen, totalOpen, allDecided };
}
