/**
 * What the check card of a file or a Canvas lists (#4170): each sentence that needs a look is a row,
 * under its heading, page or sheet, or with its slide or cell, and goes there. With every result
 * shown the rest are listed too, but where the file's own text has them beside it. A workbook's
 * formulas worked out again follow (#3278).
 */

import { Fragment, useState } from "react";
import { type FormulaResult, formulaResults } from "../../../shared/formulaResults";
import type { WorkbookCheck } from "../../../shared/verification";
import { sheetNameOfHeader } from "../../../shared/workbookTable";
import {
  ChevronDownLineIcon,
  ChevronRightLineIcon,
  ClaimMarkIcon,
  type ClaimMarkState,
} from "../components/icons";
import { MetaLine } from "../components/MetaLine";
import { Counted } from "../editor/Counted";
import { useCardPlace } from "../editor/checkPlace";
import type { FileCheckMark, FileCheckView } from "../fileCheck";
import { useLanguage, useT } from "../i18n";
import { countsAsLook, showClaim } from "./fileClaims";
import { lookOrder, rememberLooked } from "./lookOrder";
import { marksBesideText, opensInPlace, useNotDrawn } from "./opensInPlace";
import { usePrintedPages } from "./usePrintedPages";

const PAGE_SIZE = 50;

export const MARK_ICON = {
  supported: "supported",
  look: "unsupported",
  contradicted: "contradicted",
  "own-view": "own-view",
  "works-out": "works-out",
  checking: "checking",
  "not-checked": "not-checked",
  recheck: "needs-recheck",
} as const satisfies Record<FileCheckMark["state"], ClaimMarkState>;

const ORDER: readonly FileCheckMark["state"][] = [
  "contradicted",
  "look",
  "checking",
  "recheck",
  "not-checked",
  "own-view",
  "works-out",
  "supported",
];

/** What a check card lists the places of; "file" is a text or CSV file. */
export type ListKind = "word" | "pdf" | "web" | "deck" | "workbook" | "canvas" | "file";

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
  const printed = usePrintedPages(kind === "pdf" ? file.checkDoc.of : null);
  const tab = useCardPlace(file.checkDoc.targetId);
  const notDrawn = useNotDrawn(tab);
  const press = (row: { checkId: string; page: number | null }, words: string) => {
    if (!opensInPlace(kind, file)) {
      const place = lookOrder(file, t, language).find((each) => each.checkId === row.checkId);
      if (place) rememberLooked(tab, place);
      return goTo(row.page, words);
    }
    onShown();
    showClaim(tab, row.checkId);
  };
  const [shownLimit, setShownLimit] = useState(PAGE_SIZE);
  const [notFoundOpen, setNotFoundOpen] = useState(false);
  const [notFoundLimit, setNotFoundLimit] = useState(PAGE_SIZE);
  const notFoundMarks = file.marks.filter((each) => each.notFoundApart === true);
  const shown = file.marks
    .filter(
      (each) =>
        each.notFoundApart !== true &&
        ((everyResult && !marksBesideText(kind)) || countsAsLook(each)),
    )
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const visibleShown = shown.slice(0, shownLimit);
  const visibleNotFound = notFoundOpen ? notFoundMarks.slice(0, notFoundLimit) : [];
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  const sheetOf = ({ page }: { page: number | null }): string | null => {
    const header = verification?.sheets?.[String(page)]?.split("\n", 1)[0] ?? "";
    return sheetNameOfHeader(header) ?? (verification?.workbook?.sheet || null);
  };
  const formulas = kind === "workbook" ? formulaResults(file, t, language) : [];
  const sheets = new Set(kind === "workbook" ? [...file.marks, ...formulas].map(sheetOf) : []);
  const headingOfSheet = (row: { page: number | null }) => (sheets.size > 1 ? sheetOf(row) : null);
  const headingOf = (mark: FileCheckMark | undefined): string | null | undefined => {
    if (!mark) return null;
    if (kind === "workbook") return headingOfSheet(mark);
    if (kind !== "pdf") return kind === "deck" ? null : mark.under;
    return mark.page === null || printed === null
      ? null
      : t("corrections.place.page", { page: printed.get(mark.page) ?? mark.page });
  };
  const where = (mark: FileCheckMark): string | null => {
    const cell = mark.blockId
      ? (file.cellNames[mark.blockId] ?? verification?.workbook?.cells?.[mark.blockId])
      : undefined;
    if (cell) return cell;
    if (mark.page === null || (kind !== "deck" && kind !== "workbook")) return null;
    if (kind === "deck") return t("viewer.slide.label", { number: String(mark.page) });
    return sheets.size > 1 ? null : sheetOf(mark);
  };
  const renderRows = (rows: readonly FileCheckMark[], itemTestId: string) =>
    rows.map((mark, at) => {
      const place = where(mark);
      const under = headingOf(mark);
      const heading = under !== headingOf(rows[at - 1]) ? under : null;
      return (
        <Fragment key={mark.checkId}>
          <RowsHeading words={heading} />
          <button
            type="button"
            data-testid={itemTestId}
            data-state={mark.state}
            disabled={notDrawn}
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
    });
  const Chevron = notFoundOpen ? ChevronDownLineIcon : ChevronRightLineIcon;
  const notFoundWords =
    notFoundMarks.length > 0
      ? t(
          notFoundMarks.length === 1
            ? "checks.row.notFoundInDocuments.one"
            : "checks.row.notFoundInDocuments",
          { count: format(notFoundMarks.length) },
        )
      : "";
  return (
    <div className="file-check-places thin-scrollbar">
      {shown.length > 0 && (
        <div className="check-rows" data-testid="file-check-list">
          {renderRows(visibleShown, "file-check-item")}
          {shown.length > visibleShown.length && (
            <button
              type="button"
              data-testid="file-check-show-more"
              className="check-row"
              onClick={() => setShownLimit((limit) => limit + PAGE_SIZE)}
            >
              <span className="check-row-text text-ink-secondary">{t("checks.row.showMore")}</span>
            </button>
          )}
        </div>
      )}
      {kind === "workbook" && verification?.workbook && (
        <FileFormulas
          results={formulas}
          workbook={verification.workbook}
          headingOf={headingOfSheet}
          onPress={notDrawn ? null : (result) => press(result, result.quote)}
        />
      )}
      {notFoundMarks.length > 0 && (
        <div className="check-rows" data-testid="file-check-not-found">
          <button
            type="button"
            data-testid="file-check-not-found-toggle"
            aria-expanded={notFoundOpen}
            className="check-row"
            onClick={() => setNotFoundOpen((was) => !was)}
          >
            <span className="check-row-mark">
              <Chevron className="size-3.5 text-ink-meta" />
            </span>
            <span className="check-row-text">
              <Counted text={notFoundWords} count={format(notFoundMarks.length)} />
            </span>
          </button>
          {notFoundOpen && (
            <div className="check-rows" data-testid="file-check-not-found-list">
              {renderRows(visibleNotFound, "file-check-not-found-item")}
              {notFoundMarks.length > visibleNotFound.length && (
                <button
                  type="button"
                  data-testid="file-check-not-found-more"
                  className="check-row"
                  onClick={() => setNotFoundLimit((limit) => limit + PAGE_SIZE)}
                >
                  <span className="check-row-text text-ink-secondary">
                    {t("checks.row.showMore")}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** What the rows after it stand under in the file, said once above them (#5040). */
const RowsHeading = ({ words }: { words: string | null | undefined }) =>
  words ? (
    <p data-testid="file-check-heading" className="file-check-heading">
      {words}
    </p>
  ) : null;

/** A workbook's formulas worked out again: how many, and each whose saved result differs or that leaves out a figure. */
function FileFormulas({
  results,
  workbook,
  headingOf,
  onPress,
}: {
  results: readonly FormulaResult[];
  workbook: WorkbookCheck;
  headingOf(result: FormulaResult): string | null;
  onPress: ((result: FormulaResult) => void) | null;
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
      {results.map((result, at) => {
        const under = headingOf(result);
        const before = results[at - 1];
        return (
          <Fragment key={result.checkId}>
            <RowsHeading words={before && headingOf(before) === under ? null : under} />
            <button
              type="button"
              data-testid="file-check-formula"
              data-cell={result.address.slice(result.address.lastIndexOf("!") + 1)}
              disabled={onPress === null}
              className="check-row"
              aria-label={t("verify.formulas.next", { cell: result.name })}
              onClick={() => onPress?.(result)}
            >
              <span className="check-row-mark">
                <ClaimMarkIcon state={MARK_ICON[result.state]} className="mind-health-icon" />
              </span>
              <span className="check-row-text">{result.text}</span>
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}
