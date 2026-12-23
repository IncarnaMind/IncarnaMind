/**
 * Going to a check's result on a sheet or a slide (#4972): its row in the check card, and Next on
 * the sentence's card, ask the tab's viewer to bring the place into view and open the card there.
 */
import { useMemo } from "react";
import { create } from "zustand";
import type { Document } from "../../../core/api";
import { setClaimFocus, setOpenClaim } from "../checks";
import { commands } from "../commands/registry";
import type { FileCard } from "../editor/fileCardContext";
import type { FileCheckMark } from "../fileCheck";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { useWalls } from "../turnWall";
import { keptInsideName } from "../walls";
import { useCanOpenExternally } from "./openExternally";
import { checkedLine } from "./openedForLine";
import { useVersionContentHash } from "./useDocumentFile";

interface AskedPlace {
  /** The result to open the card of: a sentence's check, or a formula's (`formulaResults`). */
  checkId: string;
}

/** What Next goes round: a result, and whether it needs a look. */
type Result = Pick<FileCheckMark, "checkId" | "state"> &
  Partial<Pick<FileCheckMark, "text" | "row" | "outdatedLook">>;

/** By tab: the place last asked for, a new object each time. */
export const useAskedPlaces = create<{ byTab: Readonly<Record<string, AskedPlace>> }>(() => ({
  byTab: {},
}));

const ask = (tab: string, place: AskedPlace) =>
  useAskedPlaces.setState(({ byTab }) => ({ byTab: { ...byTab, [tab]: place } }));

export function showClaim(tab: string, checkId: string): void {
  setOpenClaim(tab, checkId);
  setClaimFocus(tab, checkId);
  ask(tab, { checkId });
}

/** Forgets the place asked for in `tab`, once it is shown. */
export const placeShown = (tab: string) =>
  useAskedPlaces.setState(({ byTab: { [tab]: _, ...byTab } }) => ({ byTab }));

export const needsLook = (mark: Result): boolean =>
  mark.state === "look" || mark.state === "contradicted";

/** Whether the card's needs-a-look row counts it: one out of date among them. */
export const countsAsLook = (mark: Result): boolean =>
  needsLook(mark) || mark.outdatedLook === true;

/** The others that need a look, in the file's order from the one after `checkId`, round to the first. */
const othersToLook = (marks: readonly Result[], checkId: string): Result[] => {
  const at = marks.findIndex((mark) => mark.checkId === checkId);
  return [...marks.slice(at + 1), ...marks.slice(0, Math.max(at, 0))].filter(countsAsLook);
};

export const nextToLook = (marks: readonly Result[], checkId: string): Result | undefined =>
  othersToLook(marks, checkId)[0];

/** What the sentence cards of a file's viewer offer. */
export function useFileCard(
  document: Document,
  tab: string,
  marks: readonly Result[],
  placeOf: (checkId: string) => string | null,
): FileCard {
  const t = useT();
  const oldVersion = useVersionContentHash() !== null;
  const walls = useWalls();
  const opens = useCanOpenExternally(document);
  return useMemo(
    () => ({
      placeOf,
      keptInside: (documentId) => keptInsideName(walls, documentId, null),
      beside(checkId) {
        const others = othersToLook(marks, checkId);
        const next = others[0];
        const previous = others.at(-1);
        return next && previous
          ? {
              next: () => showClaim(tab, next.checkId),
              previous: () => showClaim(tab, previous.checkId),
            }
          : null;
      },
      lineOf(checkId) {
        const mark = marks.find((each) => each.checkId === checkId);
        // An old version's lines never change.
        if (oldVersion || !mark || mark.text === undefined || !needsLook(mark)) return null;
        return checkedLine(document.id, {
          text: mark.text,
          ...(mark.row && { row: mark.row }),
        });
      },
      openIn:
        document.kind === "xlsx" && !oldVersion && opens
          ? {
              label: t("viewer.sheet.openInExcel"),
              run: () =>
                void commands
                  .run("document.openExternally", {
                    selection: [{ kind: "document", id: document.id }],
                    focus: null,
                    surface: "viewer",
                  })
                  .catch(useAppStore.getState().reportError),
            }
          : null,
    }),
    [document, tab, marks, placeOf, walls, oldVersion, opens, t],
  );
}
