/**
 * A workbook's check on its sheets (#4972): each cell that needs a look is marked in its result's
 * colour, and pressing one, or its row in the check card, opens the sentence's own card beside it.
 */
import { EditorContent } from "@tiptap/react";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { Document } from "../../../core/api";
import { cellIndex } from "../../../core/documents/formats/sheetLayout";
import { type FormulaResult, formulaResults } from "../../../shared/formulaResults";
import { columnName } from "../../../shared/units";
import { setClaimFocus, setOpenClaim, useChecks } from "../checks";
import { ClaimMarkIcon } from "../components/icons";
import { ClaimMark } from "../editor/ClaimCheckCard";
import { useCardPlace } from "../editor/checkPlace";
import { type ShownClaim, shownClaims } from "../editor/claimChecks";
import { FileCardContext } from "../editor/fileCardContext";
import { InReplyContext, MindIdContext } from "../editor/mindContext";
import { useEveryCheckResult } from "../editor/useEveryCheckResult";
import { type FileCheckView, useFileCheck } from "../fileCheck";
import { useLanguage, useT } from "../i18n";
import { itemKey } from "../itemCheck";
import { useCheckEditor, useDocumentFolder } from "./checkEditor";
import { MARK_ICON } from "./FileCheckList";
import { FormulaCellCard } from "./FormulaCellCard";
import { placeShown, useAskedPlaces, useFileCard } from "./fileClaims";
import { type CellMark, type CellPlace, cellMarksOf } from "./sheetCells";
import { useVersionContentHash } from "./useDocumentFile";

/** What a mark's icon takes of its cell: 11px, and 3px each side. */
const ICON_ROOM = 17;

export interface SheetCheck extends ReturnType<typeof cellMarksOf> {
  tab: string;
  document: Document;
  file: FileCheckView;
  formulas: readonly FormulaResult[];
}

/** The check of the workbook as `shownHash` holds it; null where another version was checked. */
export function useSheetCheck(
  document: Document,
  shownHash: string | undefined,
): SheetCheck | null {
  const t = useT();
  const language = useLanguage();
  const version = useVersionContentHash();
  const file = useFileCheck(document.id, version);
  const tab = useCardPlace(file?.checkDoc.targetId ?? document.id);
  const everyResult = useEveryCheckResult(
    itemKey({
      kind: "file",
      documentId: document.id,
      ...(version !== null && { contentHash: version }),
    }),
  );
  const shown = shownHash === undefined || shownHash === (version ?? document.contentHash);
  return useMemo(() => {
    if (!file?.verification?.workbook?.cells || !shown) return null;
    const formulas = formulaResults(file, t, language);
    return {
      tab,
      document,
      file,
      formulas,
      ...cellMarksOf(
        file,
        everyResult,
        (heading) => t("claim.mark.label", { state: t(heading) }),
        formulas,
      ),
    };
  }, [file, shown, tab, document, everyResult, t, language]);
}

/** Calls `show` for each place asked for while the workbook shows (`showClaim`). */
export function useAskedCell(check: SheetCheck | null, show: (at: CellPlace) => void) {
  const asked = useAskedPlaces((state) => (check ? state.byTab[check.tab] : undefined));
  useEffect(() => {
    if (!check || !asked) return;
    placeShown(check.tab);
    const at = check.cells.get(asked.checkId);
    if (at) show(at);
  }, [check, asked, show]);
}

/** Opens the card of a marked cell; false where it has none. `keyboard`: the focus goes into it. */
export function openCellCard(check: SheetCheck | null, at: CellPlace, keyboard: boolean): boolean {
  const checkId = check?.marks.get(at.sheet)?.get(cellIndex(at.row, at.column))?.checkId;
  if (!check || !checkId) return false;
  setClaimFocus(check.tab, keyboard ? checkId : null);
  setOpenClaim(check.tab, checkId);
  return true;
}

export function closeCellCard(check: SheetCheck | null): void {
  if (check) setOpenClaim(check.tab, null);
}

export interface CellIconPlace {
  side: "left" | "right";
  /** On the cell's top corner, over its neighbours' edges, where its text leaves no room in it. */
  corner: boolean;
}

/**
 * How a marked cell is drawn: washed as a sentence is, its icon at the side its text leaves free.
 * Where that has no room, a result that needs a look has its icon on the cell's corner (#5002), and
 * one with no wash of its own a line along its foot. `under`: the side whose neighbour is drawn
 * over the cell, as a row's number is over the first column, so no corner there shows whole.
 */
export function cellCheckLook(
  mark: CellMark,
  cell: {
    filled: boolean;
    textWidth: number;
    width: number;
    right: boolean;
    under: "left" | "right" | null;
  },
): { className: string; shadow: string | null; icon: CellIconPlace | null } {
  const room = cell.textWidth + 2 * ICON_ROOM <= cell.width || cell.textWidth === 0;
  const washed = mark.wash === "unsupported" || mark.wash === "contradicted";
  const free = cell.right ? "left" : "right";
  const shows = cell.under === "left" ? "right" : "left";
  return {
    className: `viewer-cell--check ${mark.wash ? `claim-wash claim-wash--${mark.wash}` : ""}`,
    shadow:
      washed && cell.filled
        ? `inset 0 0 0 9999px var(--check-overlay-${mark.wash})`
        : washed || room
          ? null
          : "inset 0 -2px 0 var(--check-line)",
    icon: room
      ? { side: free, corner: false }
      : washed
        ? { side: free === cell.under ? shows : free, corner: true }
        : null,
  };
}

export function CellCheckIcon({ mark, at }: { mark: CellMark; at: CellIconPlace }) {
  return (
    <span
      className="viewer-cell-check"
      data-side={at.side}
      data-corner={at.corner ? "" : undefined}
      aria-hidden="true"
    >
      <ClaimMarkIcon state={MARK_ICON[mark.state]} className="margin-check-icon" />
    </span>
  );
}

/** The open result's id on this sheet, its cell and what the card is headed with. */
export function useOpenCell(check: SheetCheck | null, sheet: string) {
  const checkId = useChecks((state) =>
    check ? (state.openClaim[check.tab] ?? state.peekingClaim[check.tab] ?? null) : null,
  );
  const at = checkId === null ? undefined : check?.cells.get(checkId);
  return checkId !== null && at?.sheet === sheet ? { checkId, at } : null;
}

/** The open cell's outline and its sentence's card, the one a Word file's sentence has. */
export function SheetClaim({
  check,
  checkId,
  box,
  hidden,
  onClosed,
}: {
  check: SheetCheck;
  checkId: string;
  /** Where the cell shows; null while it is scrolled away, and the card with it. */
  box: CSSProperties | null;
  /** What hides the cell itself, where the card stands at the nearest one shown. */
  hidden(at: CellPlace): "row" | "column" | null;
  /** The card went and left the focus nowhere. */
  onClosed(): void;
}) {
  const t = useT();
  const { document, file, tab, cells, results, formulas } = check;
  const formula = formulas.find((each) => each.checkId === checkId);
  const version = useVersionContentHash();
  const { editor, doc, blocks, targetId, everyResult } = useCheckEditor(file, {
    item: {
      kind: "file",
      documentId: document.id,
      ...(version !== null && { contentHash: version }),
    },
    folderId: useDocumentFolder(document.id),
  });
  const [claim, setClaim] = useState<ShownClaim | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again whenever the editor is given its content again
  useLayoutEffect(() => {
    const found = editor.isDestroyed
      ? undefined
      : shownClaims(editor.state).find((each) => each.check.id === checkId);
    setClaim(found ?? null);
  }, [editor, blocks, everyResult, checkId]);
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if (window.document.activeElement === window.document.body) onClosed();
      });
    },
    [onClosed],
  );
  const placeOf = useCallback(
    (id: string) => {
      const at = cells.get(id);
      if (!at) return null;
      const blockId = file.marks.find((each) => each.checkId === id)?.blockId ?? "";
      // A formula's card names its cell in its own line.
      const place = [`${columnName(at.column)}${at.row}`, file.cellNames[blockId]]
        .filter(Boolean)
        .join(" · ");
      const by = hidden(at);
      return by ? t(`viewer.sheet.cell.hidden.${by}`, { cell: place }) : place;
    },
    [cells, file, hidden, t],
  );
  const card = useFileCard(document, tab, results, placeOf);
  return (
    <FileCardContext.Provider value={card}>
      <InReplyContext.Provider value={true}>
        <MindIdContext.Provider value={targetId ?? document.id}>
          <div hidden>
            <EditorContent editor={editor} />
          </div>
          {box && formula && (
            <div className="viewer-cell-claim">
              <div
                data-testid="viewer-cell-open"
                className="claim-outline"
                style={{ ...box, borderRadius: 0 }}
              />
              <FormulaCellCard key={checkId} tab={tab} result={formula} box={box} />
            </div>
          )}
          {box && doc && targetId && claim && claim.check.id === checkId && (
            <div className="viewer-cell-claim">
              <div
                data-testid="viewer-cell-open"
                className="claim-outline"
                style={{ ...box, borderRadius: 0 }}
              />
              <ClaimMark
                key={checkId}
                claim={claim}
                editor={editor}
                mindId={targetId}
                doc={doc}
                shown={false}
                reveal={false}
                onRevealed={() => undefined}
                style={box}
              />
            </div>
          )}
        </MindIdContext.Provider>
      </InReplyContext.Provider>
    </FileCardContext.Provider>
  );
}
