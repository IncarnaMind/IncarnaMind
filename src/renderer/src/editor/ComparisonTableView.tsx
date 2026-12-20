import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  comparisonQuestionsOf,
  comparisonTitleOf,
  visibleComparisonQuestions,
} from "../../../shared/comparisons";
import { readProposalAttribute } from "../../../shared/proposals";
import { cancelCellCardOpen, useComparisonCells } from "../comparisonCellState";
import { expandComparisonTable, useComparisons } from "../comparisons";
import {
  comparisonTableHandles,
  type RowProblem,
  useComparisonTables,
} from "../comparisonTableState";
import { CollapseIcon, ExpandIcon, ExportLineIcon, TableLineIcon } from "../components/icons";
import { useObjectMenu } from "../components/ObjectMenu";
import { resolveProposalsIn } from "../editWithAi";
import { dialogOrMenuOpen } from "../escapeDismiss";
import { exportComparison, exportComparisonCsv } from "../exports";
import { useT } from "../i18n";
import { typesText } from "../undo";
import { ComparisonColumnHeading } from "./ComparisonColumnHeading";
import { ComparisonTableMenu } from "./ComparisonTableMenu";
import { problemCounts, shownDocumentIds, shownRowCount } from "./comparisonRowCounts";
import { useMindId } from "./mindContext";

const typingFocused = (): boolean => {
  const active = document.activeElement;
  if (!typesText(active)) return false;
  if (
    active instanceof HTMLElement &&
    active.closest('[data-testid="comparison-cell"]') &&
    !active.closest("input,textarea")
  ) {
    return false;
  }
  // A field inside the note takes Escape; the note's own editor is what the table collapses over.
  return !(active instanceof HTMLElement && active.matches('[data-testid="mind-editor"]'));
};

const NO_PROBLEMS: ReadonlySet<RowProblem> = new Set();

/**
 * Expand (DESIGN.md, Comparison table): the table fills the Mind's card
 * where it is, the note held still behind it, until Back to note or Esc. It
 * grows in place rather than over the window, so its cells stay the editor's
 * own, Citations and their cards included.
 */
function useExpandInPlace(
  wrapper: React.RefObject<HTMLElement | null>,
  tableId: string,
  expanded: boolean,
  collapse: () => void,
) {
  useLayoutEffect(() => {
    const element = wrapper.current;
    const scroller = element?.closest<HTMLElement>(".mind-scroller");
    if (!expanded || !element || !scroller) return;
    const before = { overflow: scroller.style.overflow, scrollTop: scroller.scrollTop };
    const fitCard = () => {
      element.style.marginLeft = "0px";
      const box = scroller.getBoundingClientRect();
      const from = element.getBoundingClientRect().left;
      element.style.width = `${scroller.clientWidth}px`;
      element.style.height = `${scroller.clientHeight}px`;
      element.style.marginLeft = `${box.left - from}px`;
    };
    scroller.style.overflow = "hidden";
    fitCard();
    scroller.scrollTop +=
      element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const observer = new ResizeObserver(fitCard);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      element.style.width = "";
      element.style.height = "";
      element.style.marginLeft = "";
      scroller.style.overflow = before.overflow;
      element.scrollIntoView({ block: "nearest" });
    };
  }, [wrapper, expanded]);

  useEffect(() => {
    if (!expanded) return;
    // Esc closes what is open in front of the page: a dialog or a menu, or a field the key
    // is typed in, then the table's own cell selection, and only then the expanded table,
    // even though the note's editor marks every Esc as handled.
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (dialogOrMenuOpen() || typingFocused()) return;
      cancelCellCardOpen();
      const cells = useComparisonCells.getState();
      if (cells.card?.tableId === tableId) {
        event.preventDefault();
        event.stopPropagation();
        cells.closeCard();
        return;
      }
      if ((cells.selected[tableId]?.cells.length ?? 0) > 0) {
        event.preventDefault();
        event.stopPropagation();
        cells.clearSelection(tableId);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      collapse();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [tableId, expanded, collapse]);
}

/**
 * A comparison table from an earlier version (#98; DESIGN.md, Comparison table): "Comparison
 * table · N Documents × M Questions", the counts of its cells that found nothing or failed,
 * Accept all · Reject all while it waits as a change, and Expand. Then the table as it was
 * written: the Document column sticky as it scrolls sideways, and a heading row of its
 * Questions. Its rows and columns stay as they are; turned into a plain table, it is edited
 * as one.
 */
export function ComparisonTableView({ node, editor }: ReactNodeViewProps) {
  const t = useT();
  const mindId = useMindId();
  const tableId = String(node.attrs.id ?? "");
  const columns = comparisonQuestionsOf(node.attrs);
  const questions = visibleComparisonQuestions(columns);
  const hidden = columns.filter((column) => column.hidden === true);
  const proposal = readProposalAttribute(node.attrs.proposal);
  const expanded = useComparisons((state) => state.expanded === tableId);
  const filters = useComparisonTables((state) => state.filters.get(tableId) ?? NO_PROBLEMS);
  const tableMenu = useObjectMenu({ kind: "comparisonTable", id: tableId });
  const wrapper = useRef<HTMLDivElement>(null);
  const hiddenIds = new Set(hidden.map((column) => column.id));
  const counts = problemCounts(node, hiddenIds);
  const hasProblems = counts.nothing > 0 || counts.failed > 0;
  const shown = shownRowCount(node, hiddenIds, filters);
  const name = comparisonTitleOf(node.attrs) || t("comparison.title");
  const meta = `${t(node.childCount === 1 ? "comparison.documents.one" : "comparison.documents.other", { count: node.childCount })} × ${t(questions.length === 1 ? "comparison.questions.one" : "comparison.questions.other", { count: questions.length })}`;
  const title = `${name} · ${meta}`;
  const hiddenKey = hidden.map((column) => column.id).join("\n");
  const lastShown = questions.at(-1)?.id ?? null;
  // The cells are drawn in the document's order, which is the Questions': a hidden column's
  // cells are hidden, and the last column shown keeps the grid's outer edge. Read by
  // `questionId`, so a move, a hide or a show keeps this right however the rows arrive.
  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    const hiddenNow = new Set(hiddenKey === "" ? [] : hiddenKey.split("\n"));
    let applied = "";
    const apply = () => {
      const cells = element.querySelectorAll<HTMLElement>(
        ".comparison-row-cells > .comparison-cell[data-question-id]",
      );
      // A keystroke elsewhere in the note changes no cell's column: one signature keeps this off it.
      const signature = `${hiddenKey}\n${lastShown ?? ""}\n${cells.length}`;
      if (signature === applied) return;
      applied = signature;
      for (const cell of cells) {
        const questionId = cell.dataset.questionId ?? "";
        cell.hidden = hiddenNow.has(questionId);
        if (questionId === lastShown) cell.dataset.lastShown = "true";
        else delete cell.dataset.lastShown;
      }
    };
    apply();
    editor.on("transaction", apply);
    return () => {
      editor.off("transaction", apply);
    };
  }, [editor, hiddenKey, lastShown]);
  // A row hides itself from the counts the User clicked: it needs the columns its table hides.
  useEffect(() => {
    useComparisonTables
      .getState()
      .setHiddenColumns(tableId, hiddenKey === "" ? [] : hiddenKey.split("\n"));
  }, [tableId, hiddenKey]);
  // A filter left on with nothing to show would hide every row and leave no count to
  // press to bring them back, so it clears once no problem cell is left.
  useEffect(() => {
    if (hasProblems || filters.size === 0) return;
    useComparisonTables.getState().clearFilter(tableId);
  }, [tableId, hasProblems, filters.size]);
  const editable = editor.isEditable;
  const handle = { editor, mindId, tableId };

  useEffect(() => {
    const entry = { editor, mindId, tableId };
    comparisonTableHandles.set(tableId, entry);
    return () => {
      if (comparisonTableHandles.get(tableId) === entry) comparisonTableHandles.delete(tableId);
    };
  }, [tableId, editor, mindId]);

  useExpandInPlace(wrapper, tableId, expanded, () => expandComparisonTable(null));

  const resolve = (outcome: "accept" | "reject") => {
    if (proposal) resolveProposalsIn(editor, mindId, [proposal.id], outcome);
  };

  const gridTemplateColumns = [
    "minmax(132px, 168px)",
    ...questions.map((question) =>
      question.width ? `${Math.round(question.width)}px` : "minmax(156px, 1fr)",
    ),
  ].join(" ");

  return (
    <NodeViewWrapper
      ref={wrapper}
      data-testid="comparison-table"
      data-comparison-table={tableId}
      data-expanded={expanded || undefined}
      data-pending={proposal ? "true" : undefined}
      data-no-columns={questions.length === 0 ? "true" : undefined}
      className="comparison-table"
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the table's title line takes the keys that open its menu. */}
      <div
        contentEditable={false}
        data-comparison-ui
        data-testid="comparison-head"
        tabIndex={editable ? 0 : undefined}
        {...(editable ? tableMenu.rowProps : {})}
        className="comparison-head"
      >
        {expanded && <TableLineIcon className="shrink-0 text-ink-meta" />}
        <span data-testid="comparison-title" className="comparison-title" title={title}>
          <span className="comparison-name" data-testid="comparison-name">
            {name}
          </span>
          <span className="comparison-meta" data-testid="comparison-meta">{` · ${meta}`}</span>
        </span>
        <span className="comparison-status">
          {(hasProblems || filters.size > 0) && (
            <span aria-hidden="true" className="comparison-sep">
              ·
            </span>
          )}
          {counts.nothing > 0 && (
            <button
              type="button"
              data-testid="comparison-count-nothing"
              className="comparison-count"
              aria-pressed={filters.has("nothing")}
              title={t("comparison.status.nothingTip")}
              onClick={() => useComparisonTables.getState().toggleFilter(tableId, "nothing")}
            >
              {t("comparison.status.nothing", { count: counts.nothing })}
            </button>
          )}
          {counts.nothing > 0 && counts.failed > 0 && (
            <span aria-hidden="true" className="comparison-sep">
              ·
            </span>
          )}
          {counts.failed > 0 && (
            <button
              type="button"
              data-testid="comparison-count-failed"
              className="comparison-count"
              aria-pressed={filters.has("failed")}
              title={t("comparison.status.failedTip")}
              onClick={() => useComparisonTables.getState().toggleFilter(tableId, "failed")}
            >
              {t("comparison.status.failed", { count: counts.failed })}
            </button>
          )}
          {filters.size > 0 && (
            <>
              <span aria-hidden="true" className="comparison-sep">
                ·
              </span>
              <span data-testid="comparison-showing" className="comparison-showing">
                {t("comparison.status.showing", { shown, total: node.childCount })}
              </span>
              <button
                type="button"
                data-testid="comparison-clear-filter"
                className="comparison-action"
                onClick={() => useComparisonTables.getState().clearFilter(tableId)}
              >
                {t("comparison.status.clearFilter")}
              </button>
            </>
          )}
        </span>
        {editable && proposal && (
          <span className="comparison-proposal">
            <button
              type="button"
              data-testid="comparison-accept-all"
              className="comparison-action comparison-action--accept"
              onClick={() => resolve("accept")}
            >
              {t("proposal.acceptAll")}
            </button>
            <button
              type="button"
              data-testid="comparison-reject-all"
              className="comparison-action"
              onClick={() => resolve("reject")}
            >
              {t("proposal.rejectAll")}
            </button>
          </span>
        )}
        <span className="comparison-head-end">
          {editable && <ComparisonTableMenu handle={handle} hidden={hidden} />}
          {expanded && (
            <>
              <button
                type="button"
                data-testid="comparison-export-excel"
                className="comparison-export"
                onClick={() => void exportComparison(mindId, tableId)}
              >
                <ExportLineIcon />
                {t("export.excel.button")}
              </button>
              <button
                type="button"
                data-testid="comparison-export-csv"
                className="comparison-export"
                onClick={() =>
                  void exportComparisonCsv(
                    mindId,
                    tableId,
                    shownDocumentIds(node, hiddenIds, filters),
                  )
                }
              >
                <ExportLineIcon />
                {t("export.csv.button")}
              </button>
            </>
          )}
          {expanded ? (
            <button
              type="button"
              data-testid="comparison-back"
              className="comparison-back"
              onClick={() => expandComparisonTable(null)}
            >
              <CollapseIcon />
              {t("comparison.back")}
              <kbd>Esc</kbd>
            </button>
          ) : (
            <button
              type="button"
              data-testid="comparison-expand"
              className="comparison-expand"
              aria-label={t("comparison.expand")}
              title={t("comparison.expand")}
              onClick={() => expandComparisonTable(tableId)}
            >
              <ExpandIcon />
            </button>
          )}
        </span>
      </div>
      <div className="comparison-frame">
        {/* biome-ignore lint/a11y/useSemanticElements: a grid whose rows step aside (display: contents), so its first column can stick; the editor draws its rows. */}
        <div
          className="comparison-scroll"
          role="table"
          aria-label={title}
          style={{ gridTemplateColumns } as React.CSSProperties}
        >
          {/* biome-ignore lint/a11y/useSemanticElements lint/a11y/useFocusableInteractive: the table's heading row, as its grid needs it; nothing in it takes the focus. */}
          <div
            className="comparison-head-row"
            role="row"
            contentEditable={false}
            data-comparison-ui
          >
            {/* biome-ignore lint/a11y/useSemanticElements lint/a11y/useFocusableInteractive: a heading cell of the grid above, read with it. */}
            <div className="comparison-corner" role="columnheader">
              {t("comparison.document")}
            </div>
            {questions.map((question) => (
              <ComparisonColumnHeading
                key={question.id}
                question={question}
                lastShown={question.id === lastShown}
              />
            ))}
          </div>
          <NodeViewContent className="comparison-rows" />
        </div>
      </div>
    </NodeViewWrapper>
  );
}
