import { mindName } from "../../shared/naming";
import type { Mind } from "../api";

/** A live Note's name, as the User sees it and as their AI may read it; "" for a Note that is gone. */
export function noteTitles(deps: {
  minds(): readonly Mind[];
  /** An untitled Note's name without what a Folder keeps inside (#4936). */
  gatedAutoTitle(mind: Mind): string;
}) {
  const named = (mindId: string, nameOf: (mind: Mind) => string) => {
    const mind = deps.minds().find((each) => each.id === mindId);
    return mind ? nameOf(mind) : "";
  };
  return {
    titleOf: (mindId: string) => named(mindId, mindName),
    titleForAi: (mindId: string) =>
      named(mindId, (mind) => mind.title || deps.gatedAutoTitle(mind)),
  };
}
