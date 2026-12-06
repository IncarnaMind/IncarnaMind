import { useMemo } from "react";
import { useAiOutputsStore, useAiOutputsSubscription } from "./aiOutputsStore";
import { type AllItem, allItemsOf } from "./allItems";
import { useCanvases } from "./canvases";
import { useMindNoteStates } from "./home";
import type { HomeNoteReading } from "./homeNoteStates";
import { useMeetings } from "./meetings";
import { useAppStore } from "./store";

export interface AllItems {
  items: readonly AllItem[];
  /** Each Note's Check state and writer, read as the page asks for them. */
  readings: ReadonlyMap<string, HomeNoteReading>;
}

/** Every item the User has, as All lists them, with each Note's Check state as it is read. */
export function useAllItems(): AllItems {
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
  const items = useMemo(
    () => allItemsOf({ documents, minds, canvases, aiOutputs, meetings, writers, documentFolders }),
    [documents, minds, canvases, aiOutputs, meetings, writers, documentFolders],
  );
  return { items, readings };
}
