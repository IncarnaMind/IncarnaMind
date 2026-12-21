import type { CoreEventListener, CoreEventName, Unsubscribe } from "../api";
import type { LaidOutConversation } from "./conversationFilesLaidOut";

export interface ReachEvents {
  on<E extends CoreEventName>(event: E, listener: CoreEventListener<E>): Unsubscribe;
}

/** Changes after which a Document or Note may have left a conversation's reach (#4392). */
const NARROWING_EVENTS: readonly CoreEventName[] = [
  "documents.removed",
  "documents.moved",
  "documents.tagged",
  "library.changed",
  "library.assignments",
  "linkedFolders.changed",
  "minds.changed",
  "agents.changed",
];

/** Starts the watch on the core's events and its pass over what an earlier run left. */
export function wireReachWatch(
  watch: {
    changed(): void;
    start(load: () => Promise<readonly LaidOutConversation[]>): void;
    close(): void;
  },
  events: ReachEvents,
  lifetime: AbortSignal,
  load: () => Promise<readonly LaidOutConversation[]>,
): void {
  for (const name of NARROWING_EVENTS) events.on(name, () => watch.changed());
  lifetime.addEventListener("abort", () => watch.close(), { once: true });
  watch.start(load);
}
