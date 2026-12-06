import { useMemo } from "react";
import { useAiOutputsStore, useAiOutputsSubscription } from "./aiOutputsStore";
import { type AllItem, allItemsOf } from "./allItems";
import { useCanvases } from "./canvases";
import { useMindNoteStates } from "./home";
import { useMeetings } from "./meetings";
import { useAppStore } from "./store";

/** Every item the User has, as All lists them. */
export function useAllItems(): readonly AllItem[] {
  useAiOutputsSubscription();
  const documents = useAppStore((state) => state.documents);
  const minds = useAppStore((state) => state.minds);
  const canvases = useCanvases((state) => state.canvases);
  const aiOutputs = useAiOutputsStore((state) => state.items);
  const meetings = useMeetings((state) => state.meetings);
  const assignments = useAppStore((state) => state.library?.assignments);
  const documentFolders = useMemo(
    () => new Map(assignments?.map((each) => [each.documentId, each.groupId])),
    [assignments],
  );
  const readings = useMindNoteStates(minds);
  const writers = useMemo(() => {
    const found = new Map<string, string>();
    for (const [mindId, reading] of readings) {
      if (reading.writer) found.set(mindId, reading.writer);
    }
    return found;
  }, [readings]);
  return useMemo(
    () => allItemsOf({ documents, minds, canvases, aiOutputs, meetings, writers, documentFolders }),
    [documents, minds, canvases, aiOutputs, meetings, writers, documentFolders],
  );
}
