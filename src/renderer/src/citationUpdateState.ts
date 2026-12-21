import type { Editor } from "@tiptap/core";
import { useSyncExternalStore } from "react";
import type {
  AgentPairing,
  CitationAttributes,
  RecheckResult,
  UpdateCitationTarget,
} from "../../core/api";
import { canShowPassage } from "../../core/checkRecord/wallGate";
import { quoteNotAtItsPlace, whereQuoteStands } from "../../shared/citations";
import { citationSentenceSpan } from "./editor/citationSentence";
import { useAppStore } from "./store";
import { rendererAgentReach, rendererWallGate } from "./walls";

const MAX_UNCLIPPED_CONTEXT = 20_000;
const CLIPPED_CONTEXT = 2_000;
/** Matches `askedChanges`'s `OPEN_WAIT_MS` (`whenMindEditor` gives up after 10 s), bounding the Update apply wait (#1741). */
export const TURN_APPLY_WAIT_MS = 10_000;

/** Waits for `work` up to `limitMs` so a hung apply cannot leave a Citation's Update stuck (#1741). */
export async function waitWithin(work: Promise<void>, limitMs = TURN_APPLY_WAIT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, limitMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const tailWholeChars = (text: string, maxUnits: number): string => {
  if (text.length <= maxUnits) return text;
  let start = text.length - maxUnits;
  const first = text.charCodeAt(start);
  if (first >= 0xdc00 && first <= 0xdfff) start += 1;
  return text.slice(start);
};

const headWholeChars = (text: string, maxUnits: number): string => {
  if (text.length <= maxUnits) return text;
  let end = maxUnits;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
};

export interface OwnAiCitationUpdate {
  documentId: string;
  documentName: string;
  newQuote: string | null;
  target?: UpdateCitationTarget;
  updatingKey?: string | null;
}

const activeUpdates = new Set<string>();
const updateListeners = new Set<() => void>();

function notifyActiveUpdates(): void {
  for (const listener of updateListeners) listener();
}

export function startCitationUpdate(key: string | null): boolean {
  if (key === null) return true;
  if (activeUpdates.has(key)) return false;
  activeUpdates.add(key);
  notifyActiveUpdates();
  return true;
}

export function finishCitationUpdate(key: string | null): void {
  if (key === null || !activeUpdates.delete(key)) return;
  notifyActiveUpdates();
}

export function citationUpdateKey(
  mindId: string | null,
  attributes: Partial<Pick<CitationAttributes, "id" | "documentId" | "contentHash" | "quote">>,
): string | null {
  if (!mindId) return null;
  if (attributes.id) return `${mindId}:id:${attributes.id}`;
  if (attributes.documentId) {
    return `${mindId}:q:${attributes.documentId}:${attributes.contentHash ?? ""}:${attributes.quote ?? ""}`;
  }
  return null;
}

export function useCitationUpdating(
  mindId: string | null,
  attributes: Partial<Pick<CitationAttributes, "id" | "documentId" | "contentHash" | "quote">>,
): boolean {
  const key = citationUpdateKey(mindId, attributes);
  return useSyncExternalStore(
    (listener) => {
      updateListeners.add(listener);
      return () => updateListeners.delete(listener);
    },
    () => key !== null && activeUpdates.has(key),
  );
}

export function ownAiUpdateOf(input: {
  editor: Editor;
  mindId: string | null;
  pos: number | undefined;
  attributes: CitationAttributes;
  documentId: string;
  documentName: string;
  newQuote: string | null;
  lookedAt: string | null;
}): OwnAiCitationUpdate {
  const { editor, mindId, pos, attributes, documentId, documentName, newQuote, lookedAt } = input;
  const span = pos === undefined ? null : citationSentenceSpan(editor.state.doc, pos);
  const clipBefore = span !== null && span.before.length > MAX_UNCLIPPED_CONTEXT;
  const clipAfter = span !== null && span.after.length > MAX_UNCLIPPED_CONTEXT;
  const target: UpdateCitationTarget | undefined =
    span && lookedAt
      ? {
          blockId: span.blockId,
          before: clipBefore ? tailWholeChars(span.before, CLIPPED_CONTEXT) : span.before,
          sentence: span.sentence,
          after: clipAfter ? headWholeChars(span.after, CLIPPED_CONTEXT) : span.after,
          ...(clipBefore && { beforeClipped: true as const }),
          ...(clipAfter && { afterClipped: true as const }),
          documentId,
          newContentHash: lookedAt,
          ...(attributes.id && { citationId: attributes.id }),
        }
      : undefined;
  return {
    documentId,
    documentName,
    newQuote,
    target,
    updatingKey: citationUpdateKey(mindId, attributes),
  };
}

/**
 * Whether a stale Citation's quote is gone (or not at its cited place with no changed-words match
 * while a whole-version look hasn't shown it moved) and needs a look (#4285, #4292).
 */
export function citationQuoteGone(
  attributes: Partial<Pick<CitationAttributes, "pageFrom" | "pageTo" | "location">>,
  recheck: RecheckResult | "failed" | null,
  said: RecheckResult | "failed" | null,
  lookedAt: string | null,
): boolean {
  if (lookedAt === null) return false;
  if (said !== null && said !== "failed" && !("keptInside" in said)) {
    return !said.changed && whereQuoteStands(attributes, said)?.standing === "gone";
  }
  return quoteNotAtItsPlace(recheck) && !recheck.changed;
}

export interface WaitableNoteAsks {
  endedByTurn?: Record<string, { state: string; changed: number; waiting?: true }>;
  byConversation: Record<
    string,
    {
      turnId: string | null;
      mindId: string;
      state: string;
      changed: number;
      waiting: readonly { mindId: string; count: number }[];
      held: readonly string[];
      queued: readonly string[];
    }
  >;
}

/** Resolves once `turnId` ends or, when queued as a held message, is discarded before starting. */
export function waitForNoteTurn<E extends { state: string; changed: number; waiting?: true }>(
  store: {
    getState: () => WaitableNoteAsks;
    subscribe: (listener: (state: WaitableNoteAsks) => void) => () => void;
  },
  conversationId: string,
  turnId: string,
  queued = false,
): Promise<E> {
  return new Promise((resolve) => {
    let seenHeld = false;
    const settled = (state: WaitableNoteAsks): boolean => {
      const ended = state.endedByTurn?.[turnId];
      if (ended) {
        resolve(ended as E);
        return true;
      }
      const ask = state.byConversation[conversationId];
      if (!ask) return false;
      if (queued && ask.turnId !== turnId && ask.state === "working") {
        if (ask.held.includes(turnId) || ask.queued.includes(turnId)) {
          seenHeld = true;
          return false;
        }
        if (seenHeld) {
          resolve({ state: "stopped", changed: 0 } as E);
          return true;
        }
        return false;
      }
      if (ask.turnId !== turnId || ask.state === "working") return false;
      resolve({
        state: ask.state,
        changed: ask.changed,
        ...(ask.waiting.some((each) => each.mindId === ask.mindId && each.count > 0) && {
          waiting: true as const,
        }),
      } as E);
      return true;
    };
    if (settled(store.getState())) return;
    const stop = store.subscribe((state) => {
      if (settled(state)) stop();
    });
  });
}

/** Filters a Citation update's new quote against the target agent's live Folder reach and walls. */
export function visibleNewQuote(
  mindId: string,
  documentId: string,
  newQuote: string | null,
  agent?: Pick<AgentPairing, "folderIds">,
): string | null {
  if (!newQuote) return null;
  const store = useAppStore.getState();
  if (!store.library || !store.documents) return null;
  const folderId = store.minds?.find((each) => each.id === mindId)?.folderId ?? null;
  const reach = agent
    ? rendererAgentReach(store.library, store.documents, agent.folderIds)
    : undefined;
  const gate = rendererWallGate(store.library, store.documents, folderId, reach);
  if (gate.seesAllDocuments) return newQuote;
  return canShowPassage({ documentId }, gate) ? newQuote : null;
}
