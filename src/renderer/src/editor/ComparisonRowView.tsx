import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { COMPARISON_ROW_NODE, COMPARISON_TABLE_NODE } from "../../../core/api";
import { type RowProblem, useComparisonTables } from "../comparisonTableState";
import { OpenBesideLineIcon } from "../components/icons";
import { openDocumentBeside } from "../documentBeside";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { rowShows } from "./comparisonRowCounts";
import { resolveDocPos } from "./docPos";

/**
 * A comparison table's row (#98, #1837): its Document's name, sticky as the table scrolls
 * sideways, its Open, then its cells. A removed Document's row says its source was removed.
 */
export function ComparisonRowView({ node, editor, getPos }: ReactNodeViewProps) {
  const t = useT();
  const documentId = String(node.attrs.documentId ?? "");
  const table = tableAbove(editor, getPos());
  const tableId = table?.tableId ?? "";
  const filters = useComparisonTables((state) => state.filters.get(tableId) ?? EMPTY_PROBLEMS);
  const hidden = useComparisonTables((state) => state.hiddenColumns.get(tableId) ?? EMPTY_COLUMNS);
  // Its name follows a Document renamed while the table shows, not only the name it was made with.
  const liveName = useAppStore(
    (state) => state.documents.find((each) => each.id === documentId)?.name ?? null,
  );
  const live = liveName !== null;
  const name = liveName ?? String(node.attrs.documentName ?? "");
  return (
    <NodeViewWrapper
      className="comparison-row"
      role="row"
      data-testid="comparison-row"
      data-row-index={table?.index ?? 0}
      data-removed={live ? "false" : "true"}
      hidden={!rowShows(node, hidden, filters)}
    >
      {/* biome-ignore lint/a11y/useSemanticElements lint/a11y/useFocusableInteractive: a row head of the table's grid, which the editor draws as a node view. */}
      <div
        className="comparison-document"
        role="rowheader"
        contentEditable={false}
        data-comparison-ui
      >
        <span className="comparison-document-name" title={name}>
          {name}
        </span>
        {!live && (
          <span className="comparison-document-removed" data-testid="comparison-source-removed">
            {t("comparison.cell.sourceRemoved")}
          </span>
        )}
        {editor.isEditable && live && (
          <span className="comparison-row-actions" data-comparison-ui>
            <button
              type="button"
              data-testid="comparison-row-open"
              className="comparison-row-open"
              aria-label={t("comparison.row.openTip", { name })}
              title={t("comparison.row.openTip", { name })}
              onClick={() => openDocumentBeside(documentId)}
            >
              <OpenBesideLineIcon />
            </button>
          </span>
        )}
      </div>
      <NodeViewContent className="comparison-row-cells" />
    </NodeViewWrapper>
  );
}

const EMPTY_PROBLEMS: ReadonlySet<RowProblem> = new Set();
const EMPTY_COLUMNS: ReadonlySet<string> = new Set();

/** The table a row is in, and where the row is among its rows. */
function tableAbove(
  editor: ReactNodeViewProps["editor"],
  pos: number | undefined,
): { tableId: string; index: number } | null {
  const at = resolveDocPos(editor.state.doc, pos);
  if (!at) return null;
  let tableId = "";
  let table = at.nodeAfter;
  for (let depth = at.depth; depth > 0; depth--) {
    const ancestor = at.node(depth);
    if (ancestor.type.name !== COMPARISON_TABLE_NODE) continue;
    tableId = String(ancestor.attrs.id ?? "");
    table = ancestor;
    break;
  }
  const row = at.nodeAfter;
  if (!tableId || !table || !row) return null;
  let index = 0;
  let rows = 0;
  table.forEach((each) => {
    if (each.type.name !== COMPARISON_ROW_NODE) return;
    if (each === row) index = rows;
    rows++;
  });
  return { tableId, index };
}
