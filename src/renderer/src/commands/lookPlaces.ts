import { goToLook } from "../editor/lookWalk";
import { looksOf } from "../editor/noteLooks";
import { noteHandle } from "./handles";
import type { Command } from "./registry";

const withLooks = () => {
  const note = noteHandle.current;
  return note && !note.editor.isDestroyed && looksOf(note.editor).length > 0 ? note : null;
};

/** Previous and Next of a sentence's card (#5037), from ⌘K; they change nothing. */
export const lookPlaceCommands: readonly Command[] = [
  {
    id: "check.nextPlace",
    label: "claim.nextPlace",
    group: "main",
    reversible: true,
    when: () => withLooks() !== null,
    run() {
      const note = withLooks();
      if (note) goToLook(note, 1);
    },
  },
  {
    id: "check.previousPlace",
    label: "claim.previousPlace",
    group: "main",
    reversible: true,
    when: () => withLooks() !== null,
    run() {
      const note = withLooks();
      if (note) goToLook(note, -1);
    },
  },
];
