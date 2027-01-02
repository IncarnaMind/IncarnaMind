/**
 * Going to a check's result on a sheet or a slide (#4972): its row in the check card, and Next on
 * the sentence's card, ask the tab's viewer to bring the place into view and open the card there.
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { Document, LookedPlace } from "../../../core/api";
import { isOffList, listAt } from "../../../shared/cellLists";
import { displayName } from "../../../shared/documentNames";
import { useAskedAgent } from "../askedAgent";
import { setClaimFocus, setOpenClaim, useChecks } from "../checks";
import { commands } from "../commands/registry";
import type { FileCard } from "../editor/fileCardContext";
import type { FileCheckMark, FileCheckView } from "../fileCheck";
import { useLanguage, useT } from "../i18n";
import { itemKey, useItemChecks } from "../itemCheck";
import { fileItem } from "../itemOutcomes";
import { useAppStore } from "../store";
import { useWalls } from "../turnWall";
import { keptInsideName } from "../walls";
import { lookOrder, rememberLooked } from "./lookOrder";
import { useCanOpenExternally } from "./openExternally";
import { checkedLine } from "./openedForLine";
import { useVersionContentHash } from "./useDocumentFile";
import { useEditAsNote } from "./useEditAsNote";

interface AskedPlace {
  /** The result to open the card of: a sentence's check, or a formula's (`formulaResults`). */
  checkId: string;
}

/** A result as its viewer has it, in the file's own order. */
type Result = Pick<FileCheckMark, "checkId" | "state"> &
  Partial<Pick<FileCheckMark, "text" | "row" | "outdatedLook" | "notFoundApart">>;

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
  mark.notFoundApart !== true && (mark.state === "look" || mark.state === "contradicted");

/** Whether the card's needs-a-look row counts it: one out of date among them. */
export const countsAsLook = (mark: Result): boolean =>
  mark.notFoundApart !== true && (needsLook(mark) || mark.outdatedLook === true);

/** `places` from the one after `at`, round to the one before it. */
const roundFrom = <Place>(places: readonly Place[], at: number): Place[] => [
  ...places.slice(at + 1),
  ...places.slice(0, Math.max(at, 0)),
];

/**
 * The places Previous and Next go to from a result's card, in the order the check card lists them;
 * from one that needs no look, the nearest before and after it in the file. `shown`: those the
 * viewer can bring into view.
 */
export function placesBeside(
  order: readonly LookedPlace[],
  shown: readonly Result[],
  checkId: string,
): { next: string; previous: string; at: { place: number; count: number } | null } | null {
  const reached = new Set(shown.map((each) => each.checkId));
  const place = order.findIndex((each) => each.checkId === checkId);
  const others =
    place >= 0
      ? roundFrom(order, place).filter((each) => reached.has(each.checkId))
      : roundFrom(
          shown,
          shown.findIndex((each) => each.checkId === checkId),
        ).filter(countsAsLook);
  const [next, previous] = [others[0], others.at(-1)];
  return next && previous
    ? {
        next: next.checkId,
        previous: previous.checkId,
        at: place >= 0 ? { place: place + 1, count: order.length } : null,
      }
    : null;
}

/** What the sentence cards of a file's viewer offer. */
export function useFileCard(
  document: Document,
  tab: string,
  file: FileCheckView | null,
  /** The results its viewer can show. */
  marks: readonly Result[],
  placeOf: (checkId: string) => string | null,
): FileCard {
  const t = useT();
  const versionHash = useVersionContentHash();
  const oldVersion = versionHash !== null;
  const walls = useWalls();
  const opens = useCanOpenExternally(document);
  const language = useLanguage();
  const item = useMemo(() => fileItem(document.id, versionHash), [document.id, versionHash]);
  const running = useItemChecks((state) => state.running[itemKey(item)] === true);
  const targetId = file?.checkDoc.targetId ?? null;
  const asked = useAskedAgent(targetId ? { kind: "check", mindId: targetId } : null, {
    item: true,
  });
  const backgroundRun = asked?.asked.background === true && asked.asked.state === "working";
  const editAsNote = useEditAsNote(
    item,
    document.kind === "docx" &&
      !oldVersion &&
      file !== null &&
      file.marks.length > 0 &&
      !running &&
      !backgroundRun
      ? document.contentHash
      : null,
    {
      name: displayName(document),
      onOpened: () => setOpenClaim(tab, null),
      registerHandle: false,
    },
  );
  const order = useMemo(() => (file ? lookOrder(file, t, language) : []), [file, t, language]);
  const opened = useChecks((state) => state.openClaim[tab] ?? null);
  useEffect(() => {
    const place = order.find((each) => each.checkId === opened);
    if (place) rememberLooked(tab, place);
  }, [order, opened, tab]);
  return useMemo(
    () => ({
      placeOf,
      keptInside: (documentId) => keptInsideName(walls, documentId, null),
      beside(checkId) {
        const places = placesBeside(order, marks, checkId);
        return (
          places && {
            next: () => showClaim(tab, places.next),
            previous: () => showClaim(tab, places.previous),
            at: places.at,
          }
        );
      },
      isOffList(checkId, text, change) {
        const { workbook } = file?.verification ?? {};
        const mark = file?.marks.find((each) => each.checkId === checkId);
        const address = workbook?.cells?.[mark?.blockId ?? ""];
        return isOffList(listAt(workbook?.lists, address), text, change);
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
      editAsNote,
    }),
    [document, tab, file, order, marks, placeOf, walls, oldVersion, opens, editAsNote, t],
  );
}
