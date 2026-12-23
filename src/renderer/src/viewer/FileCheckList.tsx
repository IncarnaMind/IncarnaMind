/**
 * What a Word file's, a deck's, a workbook's or a Canvas's check card lists (#4170): each sentence
 * that needs a look is a row, with its slide or cell, and goes there. With every result shown, the
 * rest are listed too, but for a Word file, whose text has them beside it. A workbook's formulas worked out again follow (#3278).
 */

import { Fragment } from "react";
import { type FormulaResult, formulaResults } from "../../../shared/formulaResults";
import type { WorkbookCheck } from "../../../shared/verification";
import { sheetNameOfHeader } from "../../../shared/workbookTable";
import { ClaimMarkIcon, type ClaimMarkState } from "../components/icons";
import { MetaLine } from "../components/MetaLine";
import { useCardPlace } from "../editor/checkPlace";
import type { FileCheckMark, FileCheckView } from "../fileCheck";
import { useLanguage, useT } from "../i18n";
import { showClaim } from "./fileClaims";
import { lookOrder, rememberLooked } from "./lookOrder";
import { opensInPlace } from "./opensInPlace";

export const MARK_ICON = {
  supported: "supported",
  look: "unsupported",
  contradicted: "contradicted",
  "own-view": "own-view",
  checking: "checking",
  "not-checked": "not-checked",
} as const satisfies Record<FileCheckMark["state"], ClaimMarkState>;

const ORDER: readonly FileCheckMark["state"][] = [
  "contradicted",
  "look",
  "checking",
  "not-checked",
  "own-view",
  "supported",
];

/** What a check card lists: a Word file's sentences, a deck's slides, a workbook's cells, a Canvas's page, or a text/CSV file. */
export type ListKind = "word" | "deck" | "workbook" | "canvas" | "file";

export function FileCheckList({
  kind,
  file,
  everyResult,
  goTo,
  onShown,
}: {
  kind: ListKind;
  file: FileCheckView;
  everyResult: boolean;
  /** Shows the file at the page a row came from, its words found there. */
  goTo(page: number | null, quote: string): void;
  /** A row opened its sentence's card in the file itself (#4972). */
  onShown(): void;
}) {
  const t = useT();
  const language = useLanguage();
  const { verification } = file;
  const tab = useCardPlace(file.checkDoc.targetId);
  const press = (row: { checkId: string; page: number | null }, words: string) => {
    if (!opensInPlace(kind, file)) {
      const place = lookOrder(file, t, language).find((each) => each.checkId === row.checkId);
      if (place) rememberLooked(tab, place);
      return goTo(row.page, words);
    }
    onShown();
    showClaim(tab, row.checkId);
  };
  const shown = file.marks
    .filter(
      (each) =>
        (everyResult && kind !== "word") || each.state === "look" || each.state === "contradicted",
    )
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const where = (mark: FileCheckMark): string | null => {
    const cell = mark.blockId
      ? (file.cellNames[mark.blockId] ?? verification?.workbook?.cells?.[mark.blockId])
      : undefined;
    if (cell) return cell;
    if (mark.page === null || kind === "canvas" || kind === "file" || kind === "word") return null;
    if (kind === "deck") return t("viewer.slide.label", { number: String(mark.page) });
    const held = verification?.sheets?.[String(mark.page)];
    const header = held?.split("\n", 1)[0] ?? "";
    return sheetNameOfHeader(header) ?? (verification?.workbook?.sheet || null);
  };
  const underHeadings = kind === "word" || kind === "canvas" || kind === "file";
  return (
    <div className="file-check-places thin-scrollbar">
      {shown.length > 0 && (
        <div className="check-rows" data-testid="file-check-list">
          {shown.map((mark, at) => {
            const place = where(mark);
            const heading = underHeadings && mark.under !== shown[at - 1]?.under && mark.under;
            return (
              <Fragment key={mark.checkId}>
                {heading && (
                  <p data-testid="file-check-heading" className="file-check-heading">
                    {heading}
                  </p>
                )}
                <button
                  type="button"
                  data-testid="file-check-item"
                  data-state={mark.state}
                  className="check-row"
                  onClick={() => press(mark, mark.text)}
                >
                  <span className="check-row-mark">
                    <ClaimMarkIcon state={MARK_ICON[mark.state]} className="mind-health-icon" />
                  </span>
                  <span className="check-row-text">
                    {place && <span className="file-check-place">{place}</span>}
                    <span className="file-check-words">{mark.shown ?? mark.row ?? mark.text}</span>
                  </span>
                </button>
              </Fragment>
            );
          })}
        </div>
      )}
      {kind === "workbook" && verification?.workbook && (
        <FileFormulas
          file={file}
          workbook={verification.workbook}
          onPress={(result) => press(result, result.quote)}
        />
      )}
    </div>
  );
}

/** A workbook's formulas worked out again: how many, and each whose saved result differs or that leaves out a figure. */
function FileFormulas({
  file,
  workbook,
  onPress,
}: {
  file: FileCheckView;
  workbook: WorkbookCheck;
  onPress(result: FormulaResult): void;
}) {
  const t = useT();
  const language = useLanguage();
  const { checked, unchecked, differs, leftOut = [] } = workbook;
  const unsaved = workbook.unsaved ?? 0;
  const worked = checked + unsaved;
  const totalsLeavingOut = leftOut.reduce((sum, { more }) => sum + 1 + more, 0);
  if (worked === 0 && unchecked === 0) return null;
  const count = (value: number) => ({ count: new Intl.NumberFormat(language).format(value) });
  const parts = [
    worked > 0 &&
      t(worked === 1 ? "verify.formulas.checked.one" : "verify.formulas.checked", count(worked)),
    checked > 0 && differs.length === 0 && leftOut.length === 0 && t("verify.formulas.noneDiffer"),
    differs.length > 0 &&
      t(
        differs.length === 1 ? "verify.formulas.differ.one" : "verify.formulas.differ",
        count(differs.length),
      ),
    totalsLeavingOut > 0 &&
      t(
        totalsLeavingOut === 1 ? "verify.formulas.leaveOut.one" : "verify.formulas.leaveOut",
        count(totalsLeavingOut),
      ),
    unsaved > 0 &&
      t(unsaved === 1 ? "verify.formulas.unsaved.one" : "verify.formulas.unsaved", count(unsaved)),
    unchecked > 0 &&
      t(
        unchecked === 1 ? "verify.formulas.unchecked.one" : "verify.formulas.unchecked",
        count(unchecked),
      ),
  ];
  return (
    <div data-testid="file-check-formulas" className="check-rows">
      <MetaLine className="check-card-summary" parts={parts} />
      {formulaResults(file, t, language).map((result) => (
        <button
          key={result.checkId}
          type="button"
          data-testid="file-check-formula"
          data-cell={result.address.slice(result.address.lastIndexOf("!") + 1)}
          className="check-row"
          aria-label={t("verify.formulas.next", { cell: result.name })}
          onClick={() => onPress(result)}
        >
          <span className="check-row-mark">
            <ClaimMarkIcon state={MARK_ICON[result.state]} className="mind-health-icon" />
          </span>
          <span className="check-row-text">{result.text}</span>
        </button>
      ))}
    </div>
  );
}
