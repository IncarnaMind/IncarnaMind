import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { ComparisonCellRef } from "../../core/api";
import { gateCitation, isWallBlocked } from "../../core/checkRecord/wallGate";
import { withheldDocumentLabel } from "../../core/checkRecord/withheldLabel";
import { comparisonLabelOf, comparisonQuestionsOf } from "../../shared/comparisons";
import { sourceText } from "../../shared/sources";
import type { ComparisonCellHandle } from "./comparisonCellHandle";
import { comparisonCellInRow, comparisonTableIn } from "./editor/comparisonCommands";
import { sourceContext } from "./editor/copyCitations";
import { citationsIn } from "./editor/copyNotes";
import { comparisonRowWall } from "./editor/copySanitizer";
import { translateNow } from "./i18n";
import { useAppStore } from "./store";
import { rendererWallGate } from "./walls";

/** Builds the clipboard table for selected comparison cells, withholding walled rows as ordinary copy does. */
export function copyComparisonTable(
  handle: ComparisonCellHandle,
  targets: readonly ComparisonCellRef[],
): ProseMirrorNode | null {
  const found = comparisonTableIn(handle.editor, handle.tableId);
  const { table, tableRow, tableCell, tableHeader, paragraph } = handle.editor.state.schema.nodes;
  if (!found || !table || !tableRow || !tableCell || !tableHeader || !paragraph) return null;
  const wanted = new Set(targets.map((target) => `${target.documentId}\n${target.questionId}`));
  const questions = comparisonQuestionsOf(found.table.attrs).filter(
    (question) => !question.hidden && targets.some((target) => target.questionId === question.id),
  );
  const textBlock = (text: string) =>
    paragraph.create(null, text ? handle.editor.state.schema.text(text) : null);
  const context = sourceContext();
  const store = useAppStore.getState();
  const folderId = store.minds?.find((each) => each.id === handle.mindId)?.folderId ?? null;
  const libraryLoaded = store.library !== null && store.library !== undefined;
  const gate = rendererWallGate(store.library ?? null, store.documents, folderId);
  const unrestricted = libraryLoaded && gate.seesAllDocuments;
  const header = tableRow.create(null, [
    tableHeader.create(null, textBlock(translateNow("comparison.document"))),
    ...questions.map((question) =>
      tableHeader.create(null, textBlock(comparisonLabelOf(question))),
    ),
    tableHeader.create(null, textBlock(translateNow("comparison.cell.sources"))),
  ]);
  const rows: ProseMirrorNode[] = [];
  found.table.forEach((row) => {
    const documentId = String(row.attrs.documentId ?? "");
    if (!targets.some((target) => target.documentId === documentId)) return;
    const rowWall = unrestricted
      ? null
      : comparisonRowWall(row, gate, libraryLoaded, store.documents, translateNow);
    const rowWalled = rowWall !== null && (rowWall.walled || rowWall.openDoc === null);
    const rowLabel = rowWalled
      ? rowWall.label
      : rowWall?.openDoc
        ? rowWall.openDoc.name
        : String(row.attrs.documentName ?? "");
    const cells: ProseMirrorNode[] = [tableCell.create(null, textBlock(rowLabel))];
    const cited: string[] = [];
    for (const question of questions) {
      const at = comparisonCellInRow(row, question.id);
      const source =
        !rowWalled && at && wanted.has(`${documentId}\n${question.id}`)
          ? row.child(at.index)
          : null;
      cells.push(tableCell.create(null, source?.content ?? textBlock("")));
      if (!source) continue;
      for (const citation of citationsIn(source.content)) {
        const gated = gateCitation(citation, gate);
        if (gated.ownBlocked) {
          const withheld = withheldDocumentLabel(translateNow);
          cited.push(`${comparisonLabelOf(question)}: ${withheld}`);
          continue;
        }
        const crossWalled =
          (typeof citation.verdict === "string" &&
            citation.verdict !== "" &&
            gated.verdict === null) ||
          (Array.isArray(citation.verdictDocuments) &&
            citation.verdictDocuments.some(
              (id) => typeof id === "string" && id !== "" && isWallBlocked(gate.checkId(id)),
            ));
        const sourceName = sourceText(citation, context).text;
        cited.push(
          `${comparisonLabelOf(question)}: ${sourceName}${!crossWalled && citation.quote ? ` · “${citation.quote}”` : ""}`,
        );
      }
    }
    cells.push(tableCell.create(null, textBlock(cited.join("; "))));
    rows.push(tableRow.create(null, cells));
  });
  return rows.length > 0 ? table.create(null, [header, ...rows]) : null;
}
