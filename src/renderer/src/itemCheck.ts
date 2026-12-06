/**
 * The one Check, the window's side (#4170): every Check button, a Note's, a file's, a Canvas's or a reply's,
 * presses `pressCheck` and stops with `stopItemCheck`. The core decides who checks the item and
 * where its result is kept (`checkItem`); here the window follows what it decided: a Note's run on
 * IncarnaMind's model starts with the Note's questions before a paid run, a run on the User's own
 * AI says how it goes on the button, and with neither the connected AI is asked.
 */
import { create } from "zustand";
import type {
  CanvasPageText,
  CheckItem,
  CheckItemStart,
  FileCheckMade,
  FileCheckResult,
} from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import { heardOwnAiStart } from "./askedAgent";
import { askFirstAgent } from "./askYourAi";
import { stopCheck } from "./checks";
import { core } from "./core";
import { translateNow } from "./i18n";
import { startCheckAsking } from "./mindCheck";
import { heardReplyStart } from "./replyCheck";
import { useAppStore } from "./store";

export type { CheckItem };

/** A file's check that ended with something to say: why it gave nothing, or what it checked. */
export type FileCheckOutcome = Exclude<FileCheckResult, { kind: "cancelled" }>;

/** How the window names an item's check while its target may not exist yet. */
export const itemKey = (item: CheckItem): string => {
  if (item.kind === "note") return item.mindId;
  if (item.kind === "reply") return `reply:${item.turnId}`;
  if (item.kind === "canvas") return `canvas:${item.canvasId}:${item.version}`;
  return `doc:${item.documentId}`;
};

export const useItemChecks = create<{
  /** The files being checked by IncarnaMind's own model now, by `itemKey`. */
  running: Readonly<Record<string, true>>;
  /** How a file's last check ended, when it says something, by `itemKey`. */
  outcomes: Readonly<Record<string, FileCheckOutcome>>;
}>(() => ({ running: {}, outcomes: {} }));

const setRunning = (key: string, on: boolean) =>
  useItemChecks.setState((state) => {
    const running = { ...state.running };
    if (on) running[key] = true;
    else delete running[key];
    return { running };
  });

const setOutcome = (key: string, outcome: FileCheckOutcome | null) =>
  useItemChecks.setState((state) => {
    const outcomes = { ...state.outcomes };
    if (outcome) outcomes[key] = outcome;
    else delete outcomes[key];
    return { outcomes };
  });

/** Forgets how an item's last check ended, once its problem is dealt with. */
export const dismissItemOutcome = (item: CheckItem) => setOutcome(itemKey(item), null);

/** The words for a file whose check couldn't be made. */
export function refusalWords(made: Exclude<FileCheckMade, { ok: true }>): string {
  switch (made.reason) {
    case "too-many":
      return translateNow(
        made.kind === "items" ? "verify.refused.tooManyItems" : "verify.refused.tooMany",
        {
          typed: made.typed,
          most: made.most,
        },
      );
    case "range":
      return translateNow("verify.refused.range");
    default:
      return translateNow(`verify.refused.${made.reason}` satisfies MessageKey);
  }
}

/** Follows what the core decided for the item; whether a check is running or asked for now. */
async function follow(item: CheckItem, start: CheckItemStart): Promise<boolean> {
  switch (start.kind) {
    case "refused":
      useAppStore.getState().reportError(new Error(refusalWords(start.made)));
      return false;
    case "app":
      if (item.kind === "note" && start.result === null) {
        await startCheckAsking(item.mindId);
        return true;
      }
      if (start.result && start.result.kind !== "cancelled")
        setOutcome(itemKey(item), start.result);
      return true;
    case "own-ai":
      return item.kind === "reply"
        ? heardReplyStart(item.turnId, start.start)
        : heardOwnAiStart(start.targetId, start.start);
    case "ask": {
      if (item.kind === "reply") return heardReplyStart(item.turnId, null);
      const asked = await askFirstAgent(start.targetId, { kind: "check" });
      if (asked === "none") {
        // The card says why nothing checked it: for a Note, as its own run would, such as an AI
        // of the User's that can't read it; for a file or a Canvas, no model and no AI to ask.
        if (item.kind === "note") {
          await startCheckAsking(item.mindId);
          return true;
        }
        setOutcome(itemKey(item), { kind: "not-asked", reason: "not-ready" });
      }
      return asked === "asked";
    }
  }
}

/**
 * Checks the item, one press: its claims found and checked, as the core decides. `pairingId`:
 * on that AI of the User's, in the background. `page`: a Canvas's text, for its first check.
 */
export async function pressCheck(
  item: CheckItem,
  pairingId?: string,
  page?: CanvasPageText,
): Promise<boolean> {
  const key = itemKey(item);
  setOutcome(key, null);
  const runs = item.kind === "file" || item.kind === "canvas";
  if (runs) setRunning(key, true);
  try {
    const start = await core.checkItem({
      item,
      ...(pairingId !== undefined && { pairingId }),
      ...(page && { page }),
    });
    if (runs) setRunning(key, false);
    return await follow(item, start);
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  } finally {
    if (runs) setRunning(key, false);
  }
}

/**
 * Checks the item on that AI of the User's in the background (#3606): true when it started, or
 * when that AI can't run it now and the line says why; false when it can only be asked by its link.
 */
export async function checkInBackground(item: CheckItem, pairingId: string): Promise<boolean> {
  const start = await core.checkItem({ item, pairingId });
  if (start.kind === "refused") {
    useAppStore.getState().reportError(new Error(refusalWords(start.made)));
    return true;
  }
  return start.kind === "own-ai" && (await follow(item, start));
}

/** Stops the item's check, whoever runs it: what is done stays. */
export async function stopItemCheck(item: CheckItem): Promise<void> {
  if (item.kind === "note") stopCheck(item.mindId);
  try {
    await core.stopItemCheck(item);
  } catch (error) {
    useAppStore.getState().reportError(error);
  }
}
