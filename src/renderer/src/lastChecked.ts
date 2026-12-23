import { create } from "zustand";

/**
 * The file whose Check the User pressed last since the window opened. `waiting`: it had nothing to
 * check against, so Documents added now are for it.
 */
export const useLastChecked = create<{
  documentId: string | null;
  /** When its Check was pressed, ISO 8601 UTC. */
  at: string;
  waiting: boolean;
}>(() => ({ documentId: null, at: "", waiting: false }));

/** The file whose check waits for something to check against, if one does. */
export const waitingFile = ({
  documentId,
  waiting,
}: ReturnType<typeof useLastChecked.getState>): string | null => (waiting ? documentId : null);
