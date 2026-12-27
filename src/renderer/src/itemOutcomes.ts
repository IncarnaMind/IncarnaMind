/** How an item's last check ended, when it says something, and which are being checked now (#4170). */
import { create } from "zustand";
import type { CheckItem, FileCheckResult } from "../../core/api";
import type { NoneNoticeDecision } from "./askNoneNotice";
import type { OwnAiRefusal } from "./ownAiRefusals";
import { useAppStore } from "./store";

/** A file's check that ended with something to say: why it gave nothing, or what it checked. */
export type FileCheckOutcome =
  | Exclude<FileCheckResult, { kind: "cancelled" }>
  | OwnAiRefusal
  | FileSavedAgain
  | FileCheckNoneNotice;

/** A connected AI exists, but can't read this item or is paused (`decideNoneNotice`). */
export interface FileCheckNoneNotice {
  kind: "none-notice";
  decision: Exclude<NoneNoticeDecision, { kind: "connect" }>;
}

/** The file was saved again since it was read, and what it holds now couldn't be read. */
export interface FileSavedAgain {
  kind: "saved-again";
  name: string;
  why: "held" | "online-only" | "refused";
}

/** A file as a check names it: with its version only where that isn't the one the Library holds. */
export const fileItem = (documentId: string, contentHash: string | null) => ({
  kind: "file" as const,
  documentId,
  ...(contentHash !== null && { contentHash }),
});

/** How the window names an item's check while its target may not exist yet. */
export const itemKey = (item: CheckItem): string => {
  if (item.kind === "note") return item.mindId;
  if (item.kind === "reply") return `reply:${item.turnId}`;
  if (item.kind === "canvas") return `canvas:${item.canvasId}:${item.version}`;
  return item.contentHash ? `doc:${item.documentId}:${item.contentHash}` : `doc:${item.documentId}`;
};

export const useItemChecks = create<{
  /** The files being checked by IncarnaMind's own model now, by `itemKey`. */
  running: Readonly<Record<string, true>>;
  /** How a file's last check ended, when it says something, by `itemKey`. */
  outcomes: Readonly<Record<string, FileCheckOutcome>>;
  /** The file's contentHash when its outcome was recorded, by `itemKey`. */
  outcomeHashes: Readonly<Record<string, string>>;
}>(() => ({ running: {}, outcomes: {}, outcomeHashes: {} }));

export const setRunning = (key: string, on: boolean) =>
  useItemChecks.setState((state) => {
    const running = { ...state.running };
    if (on) running[key] = true;
    else delete running[key];
    return { running };
  });

export const currentHashOf = (item: CheckItem): string | undefined => {
  if (item.kind !== "file") return undefined;
  if (item.contentHash) return item.contentHash;
  const { documents } = useAppStore.getState();
  return documents.find((doc) => doc.id === item.documentId)?.contentHash;
};

export const setOutcome = (key: string, outcome: FileCheckOutcome | null, hash?: string) =>
  useItemChecks.setState((state) => {
    const outcomes = { ...state.outcomes };
    const outcomeHashes = { ...state.outcomeHashes };
    if (outcome) {
      outcomes[key] = outcome;
      if (hash) outcomeHashes[key] = hash;
      else delete outcomeHashes[key];
    } else {
      delete outcomes[key];
      delete outcomeHashes[key];
    }
    return { outcomes, outcomeHashes };
  });

/**
 * Keeps how a check ended for the version it is about. A tab held to one version, whose file turned
 * out to have changed, still says why its press checked nothing; what the check found of the newer
 * text is said on that version alone (#5002).
 */
export function recordOutcome(
  item: CheckItem,
  outcome: FileCheckOutcome,
  checked = currentHashOf(item),
): void {
  if (item.kind !== "file" || !item.contentHash || checked === item.contentHash)
    setOutcome(itemKey(item), outcome, checked);
  else if (outcome.kind === "checked" || outcome.kind === "nothing")
    setOutcome(itemKey({ kind: "file", documentId: item.documentId }), outcome, checked);
  else setOutcome(itemKey(item), outcome, item.contentHash);
}

/** Forgets how an item's last check ended, once its problem is dealt with. */
export const dismissItemOutcome = (item: CheckItem) => setOutcome(itemKey(item), null);
