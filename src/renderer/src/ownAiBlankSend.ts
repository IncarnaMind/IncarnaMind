import type { NoteTurnEvent } from "../../core/api";
import { useNoteConversations } from "./noteConversations";

export interface StartingBlank {
  readonly pairingId: string;
  readonly mindId: string;
  readonly knownConversationIds: ReadonlySet<string>;
  adoptedConversationId: string | null;
}

/**
 * Tracks blank-conversation Sends in flight so only a matching fresh conversation's `working`
 * event for the same Note, pairing, and window is adopted (#4113).
 */
export function createBlankSendTracker() {
  const inFlight = new Set<StartingBlank>();

  return {
    start(
      pairingId: string,
      mindId: string,
      askedConversationIds: readonly string[],
    ): StartingBlank {
      const listed = useNoteConversations.getState().list.map((each) => each.id);
      const entry: StartingBlank = {
        pairingId,
        mindId,
        knownConversationIds: new Set([...askedConversationIds, ...listed]),
        adoptedConversationId: null,
      };
      inFlight.add(entry);
      return entry;
    },
    finish(entry: StartingBlank | null): void {
      if (entry) inFlight.delete(entry);
    },
    hasInFlight(pairingId: string): boolean {
      for (const each of inFlight) {
        if (each.pairingId === pairingId) return true;
      }
      return false;
    },
    adopt(event: NoteTurnEvent, clientId: string): StartingBlank | null {
      if (event.state !== "working") return null;
      for (const each of inFlight) {
        if (
          each.pairingId === event.pairingId &&
          each.mindId === event.mindId &&
          each.adoptedConversationId === null &&
          !each.knownConversationIds.has(event.conversationId) &&
          (event.askedIn === null || event.askedIn === clientId)
        ) {
          each.adoptedConversationId = event.conversationId;
          return each;
        }
      }
      return null;
    },
  };
}
