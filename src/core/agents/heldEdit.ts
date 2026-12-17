import type { Logger } from "../adapters";
import type { NoteHeldEditInput } from "../api";
import { TranslatableError } from "../errors";
import type { Database } from "../storage";
import type { NoteRequestPurpose } from "./noteAskPurpose";

export interface HeldEditable {
  turnId: string;
  words: string;
  editors: Set<string>;
  fix?: unknown;
  purpose?: NoteRequestPurpose;
  stays?: boolean;
  /** Send now was pressed while an earlier turn was still in preflight (#4113). */
  sendNowOnStart?: true;
}

/** Turn ids still held (not yet pressed Send now during preflight). */
export const activeHeldIds = (list: readonly HeldEditable[] | undefined): string[] =>
  (list ?? []).filter((each) => !each.sendNowOnStart).map((each) => each.turnId);

/** Turn ids whose Send now was pressed while an earlier turn was still in preflight (#4113). */
export const deferredSendNowIds = (list: readonly HeldEditable[] | undefined): string[] =>
  (list ?? []).filter((each) => each.sendNowOnStart).map((each) => each.turnId);

/** Turn ids in `rows` that are still held (neither sent into a run nor deferred Send now). */
export function holdingTurnIds<T extends HeldEditable>(
  rows: readonly { conversation_id: string; outcome: string }[],
  held: ReadonlyMap<string, readonly T[]>,
): Set<string> {
  const holding = new Set<string>();
  for (const row of rows) {
    if (row.outcome !== "waiting") continue;
    for (const each of held.get(row.conversation_id) ?? []) {
      if (!each.sendNowOnStart) holding.add(each.turnId);
    }
  }
  return holding;
}

export interface StoppablePairingEntry {
  readonly pairing: { readonly id: string };
  readonly stop: AbortController;
  readonly ended: Promise<unknown>;
}

/** Stops a pairing's preparations and active runs before closing warm connections (#4113). */
export async function stopPairingWork(deps: {
  pairingId: string;
  running: ReadonlyMap<string, StoppablePairingEntry>;
  preflighting: ReadonlyMap<string, StoppablePairingEntry>;
  closeWarm(): Promise<void>;
}): Promise<void> {
  const forPairing = (map: ReadonlyMap<string, StoppablePairingEntry>) =>
    [...map.values()].filter((each) => each.pairing.id === deps.pairingId);
  const pending = forPairing(deps.preflighting);
  const active = forPairing(deps.running);
  for (const each of pending) each.stop.abort();
  for (const each of active) each.stop.abort();
  await deps.closeWarm();
  await Promise.all([...pending.map((each) => each.ended), ...active.map((each) => each.ended)]);
  const stragglers = forPairing(deps.running);
  for (const each of stragglers) each.stop.abort();
  await Promise.all(stragglers.map((each) => each.ended));
  await deps.closeWarm();
}

/** Removes a held message from the per-conversation map, deleting the entry if it becomes empty. */
export function unholdFromMap<T extends HeldEditable>(
  held: Map<string, T[]>,
  conversationId: string,
  turnId: string,
): T | null {
  const list = held.get(conversationId) ?? [];
  const at = list.findIndex((each) => each.turnId === turnId);
  if (at === -1) return null;
  const [gone] = list.splice(at, 1);
  if (list.length === 0) held.delete(conversationId);
  return gone ?? null;
}

/** Removes `message` from `held` and runs `send`, restoring it in place if `send` throws (#4113). */
export function handOffHeldFromMap<T extends HeldEditable>(
  held: Map<string, T[]>,
  conversationId: string,
  message: T,
  send: () => void,
): void {
  const at = (held.get(conversationId) ?? []).findIndex((each) => each.turnId === message.turnId);
  unholdFromMap(held, conversationId, message.turnId);
  try {
    send();
  } catch (error) {
    const current = held.get(conversationId) ?? [];
    current.splice(Math.min(Math.max(0, at), current.length), 0, message);
    held.set(conversationId, current);
    throw error;
  }
}

/** Picks the next held message eligible to start when no turn is running or preflighting (#4113). */
export function pickNextHeld<T extends HeldEditable>(list: readonly T[]): T | null {
  const urgent = list.find((each) => each.sendNowOnStart && each.editors.size === 0 && !each.stays);
  const first = urgent ?? list[0];
  return first && first.editors.size === 0 && !first.stays ? first : null;
}

/** Hands off any held messages whose Send now was deferred during preflight into the started run (#4113). */
export function flushDeferredSendNow<T extends HeldEditable>(
  list: readonly T[],
  deliver: (message: T) => void,
): void {
  for (const each of [...list]) {
    if (!each.sendNowOnStart) continue;
    if (each.editors.size > 0) delete each.sendNowOnStart;
    else deliver(each);
  }
}

/** Marks matching held messages as unsent in storage and removes them from the held map (#4343). */
export function markHeldUnsent<T extends HeldEditable>(
  deps: {
    db: Database;
    now(): string;
    log: Logger;
    aborted: boolean;
    held: Map<string, T[]>;
    unhold(conversationId: string, turnId: string): unknown;
    cleanup(turnId: string): void;
    changed?(conversationId: string): void;
  },
  conversationId: string,
  only: (each: T) => boolean = () => true,
): boolean {
  const list = (deps.held.get(conversationId) ?? []).filter(only);
  const ids = list.map((each) => each.turnId);
  if (ids.length === 0) return false;
  if (deps.aborted) {
    deps.held.delete(conversationId);
    return true;
  }
  try {
    deps.db.run(
      `UPDATE own_ai_turns SET outcome = 'unsent', updated_at = ?
       WHERE outcome = 'waiting' AND id IN (${ids.map(() => "?").join(", ")})`,
      [deps.now(), ...ids],
    );
  } catch (error) {
    deps.log.warn("agents.ownAiConversation.unsentNotKept", {
      turnIds: ids.join(","),
      error: error instanceof Error ? error.name : "unknown",
    });
    for (const each of list) {
      each.stays = true;
      delete each.sendNowOnStart;
    }
    return false;
  }
  for (const id of ids) {
    deps.unhold(conversationId, id);
    deps.cleanup(id);
  }
  deps.changed?.(conversationId);
  return true;
}

/** Sends a held message now: into a running turn, deferred if preflighting, or started fresh (#4113). */
export function sendNowHeldMessage<T extends HeldEditable>(
  deps: {
    held(conversationId: string): readonly T[];
    isPreflighting(conversationId: string): boolean;
    deliverToRunning(conversationId: string, message: T): boolean;
    startHeld(conversationId: string, message: T): boolean;
    onDeferredSendNow?(conversationId: string): void;
  },
  conversationId: string,
  turnId: string,
): void {
  const message = deps.held(conversationId).find((each) => each.turnId === turnId);
  if (!message) return;
  if (message.editors.size > 0) throw new TranslatableError({ key: "error.noteAsk.heldEditing" });
  if (deps.deliverToRunning(conversationId, message)) return;
  if (deps.isPreflighting(conversationId)) {
    if (!message.sendNowOnStart) {
      message.sendNowOnStart = true;
      deps.onDeferredSendNow?.(conversationId);
    }
    return;
  }
  if (!deps.startHeld(conversationId, message))
    throw new TranslatableError({ key: "error.noteAsk.heldNotSent" });
}

/**
 * Opens or closes a held message's editor in the window `clientId` (#3765). Closed with new words,
 * the message is kept with them; once its editor is closed in every window, and none of the
 * conversation's requests runs, the oldest held goes at once. Whether the message was still held:
 * if not, it has gone, the editor doesn't open and its words aren't kept. A Check whose words
 * become another question is that question, no longer the Note's Check (#4343).
 */
export function editHeldMessage(
  deps: {
    db: Database;
    now(): string;
    log: Logger;
    /** The words as a request keeps them; throws on none. */
    clean(words: string): string;
    held(conversationId: string): readonly HeldEditable[];
    changed?(conversationId: string): void;
    told(conversationId: string): void;
    next(conversationId: string): void;
  },
  { conversationId, turnId, clientId, edit }: NoteHeldEditInput,
): boolean {
  const message = deps.held(conversationId).find((each) => each.turnId === turnId);
  if (!message || message.sendNowOnStart) return false;
  if (edit.kind === "open") {
    message.editors.add(clientId);
    return true;
  }
  let unmarked = false;
  if (edit.kind === "save") {
    const changed = deps.clean(edit.words);
    unmarked = message.purpose?.kind === "check" && changed !== message.words;
    try {
      deps.db.run(
        `UPDATE own_ai_turns SET request = ?, ${unmarked ? "purpose = NULL, " : ""}updated_at = ? WHERE id = ? AND outcome = 'waiting'`,
        [changed, deps.now(), turnId],
      );
    } catch (error) {
      deps.log.warn("agents.ownAiConversation.heldNotSaved", {
        turnId,
        error: error instanceof Error ? error.name : "unknown",
      });
      throw new TranslatableError({ key: "error.noteAsk.heldNotSaved" });
    }
    message.words = changed;
    delete message.fix;
    if (unmarked) delete message.purpose;
  }
  message.editors.delete(clientId);
  if (unmarked) deps.changed?.(conversationId);
  deps.told(conversationId);
  deps.next(conversationId);
  return true;
}
