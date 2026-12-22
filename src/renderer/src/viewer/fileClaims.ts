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
import { canOpenExternally } from "./openExternally";
import { useVersionContentHash } from "./useDocumentFile";

interface AskedPlace {
  /** The result to open the card of; null where a formula's cell is only shown. */
  checkId: string | null;
  /** The formula's cell, `Budget!B7`. */
  cell: string | null;
}

/** By tab: the place last asked for, a new object each time. */
export const useAskedPlaces = create<{ byTab: Readonly<Record<string, AskedPlace>> }>(() => ({
  byTab: {},
}));

const ask = (tab: string, place: AskedPlace) =>
  useAskedPlaces.setState(({ byTab }) => ({ byTab: { ...byTab, [tab]: place } }));

export function showClaim(tab: string, checkId: string): void {
  setOpenClaim(tab, checkId);
  setClaimFocus(tab, checkId);
  ask(tab, { checkId, cell: null });
}

export function showCell(tab: string, cell: string): void {
  setOpenClaim(tab, null);
  ask(tab, { checkId: null, cell });
}

/** Forgets the place asked for in `tab`, once it is shown. */
export const placeShown = (tab: string) =>
  useAskedPlaces.setState(({ byTab: { [tab]: _, ...byTab } }) => ({ byTab }));

export const needsLook = (mark: FileCheckMark): boolean =>
  mark.state === "look" || mark.state === "contradicted";

/** The next result after `checkId` that needs a look, in the file's order, round to the first. */
export function nextToLook(
  marks: readonly FileCheckMark[],
  checkId: string,
): FileCheckMark | undefined {
  const at = marks.findIndex((mark) => mark.checkId === checkId);
  return [...marks.slice(at + 1), ...marks.slice(0, Math.max(at, 0))].find(needsLook);
}

/** What the sentence cards of a file's viewer offer. */
export function useFileCard(
  document: Document,
  tab: string,
  marks: readonly FileCheckMark[],
  placeOf: (checkId: string) => string | null,
): FileCard {
  const t = useT();
  const oldVersion = useVersionContentHash() !== null;
  const walls = useWalls();
  return useMemo(
    () => ({
      placeOf,
      keptInside: (documentId) => keptInsideName(walls, documentId, null),
      next(checkId) {
        const next = nextToLook(marks, checkId);
        return next ? () => showClaim(tab, next.checkId) : null;
      },
      openIn:
        document.kind === "xlsx" && !oldVersion && canOpenExternally(document)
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
    [document, tab, marks, placeOf, walls, oldVersion, t],
  );
}
