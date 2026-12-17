import { type Draft, NO_MIND, useComposer } from "./composer";
import { core } from "./core";
import { WINDOW_ID } from "./layoutSlice";
import { useNoteColumns } from "./noteConversations";

const holds = (draft: Draft): boolean =>
  draft.text.trim() !== "" ||
  draft.pastes.length > 0 ||
  (draft.quotes?.length ?? 0) > 0 ||
  draft.scope !== null ||
  draft.skill !== null ||
  draft.research === true ||
  draft.analyse === true ||
  draft.tell !== undefined;

/** The Notes this window has words waiting for in a box: closing their tab keeps them (#1337). */
export function notesInUse(
  drafts: Readonly<Record<string, Draft>>,
  noteDrafts: Readonly<Record<string, string>>,
  pickedAi: Readonly<Record<string, string>> = {},
): string[] {
  const ids = new Set<string>();
  for (const [mindId, draft] of Object.entries(drafts))
    if (mindId !== NO_MIND && holds(draft)) ids.add(mindId);
  for (const [mindId, words] of Object.entries(noteDrafts))
    if (words.trim() !== "") ids.add(mindId);
  for (const mindId of Object.keys(pickedAi)) ids.add(mindId);
  return [...ids].sort();
}

/** Tells the core which Notes this window holds, before any tab of theirs can close. */
export function installNotesInUse(): void {
  let told = "";
  const tell = () => {
    const { draftByMind, selectedPairingByMind } = useNoteColumns.getState();
    const ids = notesInUse(useComposer.getState().drafts, draftByMind, selectedPairingByMind);
    const key = ids.join(",");
    if (key === told) return;
    told = key;
    core.setNotesInUse(WINDOW_ID, ids).catch((error: unknown) => {
      told = "";
      console.error("Telling the core which Notes have words waiting failed.", error);
    });
  };
  useComposer.subscribe((state, previous) => {
    if (state.drafts !== previous.drafts) tell();
  });
  useNoteColumns.subscribe((state, previous) => {
    if (
      state.draftByMind !== previous.draftByMind ||
      state.selectedPairingByMind !== previous.selectedPairingByMind
    )
      tell();
  });
  tell();
}
