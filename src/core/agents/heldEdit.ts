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
  fixAsk?: true;
  purpose?: NoteRequestPurpose;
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
  if (!message) return false;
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
        `UPDATE own_ai_turns SET request = ?, request_payload = NULL, ${unmarked ? "purpose = NULL, " : ""}updated_at = ? WHERE id = ? AND outcome = 'waiting'`,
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
    delete message.fixAsk;
    if (unmarked) delete message.purpose;
  }
  message.editors.delete(clientId);
  if (unmarked) deps.changed?.(conversationId);
  deps.told(conversationId);
  deps.next(conversationId);
  return true;
}
