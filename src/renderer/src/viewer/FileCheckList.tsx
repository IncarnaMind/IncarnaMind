/**
 * What a deck's, a workbook's or a Canvas's check card lists (#4170): none has text to draw marks
 * beside, so each sentence that needs a look is a row here, with its slide or cell, and goes there. With every
 * result shown, the rest are listed too. A workbook's formulas worked out again follow (#3278).
 */
import type { WorkbookCheck } from "../../../shared/verification";
import { sheetNameOfHeader } from "../../../shared/workbookTable";
import { ClaimMarkIcon, type ClaimMarkState } from "../components/icons";
import { MetaLine } from "../components/MetaLine";
import { shownPair } from "../editor/formulaShown";
import type { FileCheckMark, FileCheckView } from "../fileCheck";
import { useLanguage, useT } from "../i18n";

const MARK_ICON = {
  supported: "supported",
  look: "unsupported",
  contradicted: "contradicted",
  checking: "checking",
  "not-checked": "not-checked",
} as const satisfies Record<FileCheckMark["state"], ClaimMarkState>;

const ORDER: readonly FileCheckMark["state"][] = [
  "contradicted",
  "look",
  "checking",
  "not-checked",
  "supported",
];

/** What a check card lists: a deck's slides, a workbook's cells, a Canvas's page, or a text/CSV file. */
export type ListKind = "deck" | "workbook" | "canvas" | "file";

export function FileCheckList({
  kind,
  file,
  everyResult,
  goTo,
}: {
  kind: ListKind;
  file: FileCheckView;
  everyResult: boolean;
  /** Shows the file at the page a row came from, its words found there. */
  goTo(page: number | null, quote: string): void;
}) {
  const t = useT();
  const { verification } = file;
  const shown = file.marks
    .filter((each) => everyResult || each.state === "look" || each.state === "contradicted")
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const where = (mark: FileCheckMark): string | null => {
    const cell = mark.blockId
      ? (file.cellNames[mark.blockId] ?? verification?.workbook?.cells?.[mark.blockId])
      : undefined;
    if (cell) return cell;
    if (mark.page === null || kind === "canvas" || kind === "file") return null;
    if (kind === "deck") return t("viewer.slide.label", { number: String(mark.page) });
    const held = verification?.sheets?.[String(mark.page)];
    const header = held?.split("\n", 1)[0] ?? "";
    return sheetNameOfHeader(header) ?? (verification?.workbook?.sheet || null);
  };
  return (
    <>
      {shown.length > 0 && (
        <div className="check-rows" data-testid="file-check-list">
          {shown.map((mark) => {
            const place = where(mark);
            return (
              <button
                key={mark.checkId}
                type="button"
                data-testid="file-check-item"
                data-state={mark.state}
                className="check-row"
                onClick={() => goTo(mark.page, mark.text)}
              >
                <span className="check-row-mark">
                  <ClaimMarkIcon state={MARK_ICON[mark.state]} className="mind-health-icon" />
                </span>
                <span className="check-row-text">
                  {place && <span className="file-check-place">{place}</span>}
                  {mark.row ?? mark.text}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {kind === "workbook" && verification?.workbook && (
        <FileFormulas
          workbook={verification.workbook}
          pages={verification.pages}
          names={file.cellNames}
          goTo={goTo}
        />
      )}
    </>
  );
}

/** A workbook's formulas worked out again: how many, and each whose saved result differs or that leaves out a figure. */
function FileFormulas({
  workbook,
  pages,
  names,
  goTo,
}: {
  workbook: WorkbookCheck;
  pages: Readonly<Record<string, number>>;
  names: Readonly<Record<string, string>>;
  goTo(page: number | null, quote: string): void;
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
  const nameOf = (each: { blockId: string; cell: string }) =>
    names[each.blockId] ?? workbook.cells?.[each.blockId] ?? each.cell;
  const list = new Intl.ListFormat(language, { type: "conjunction" });
  return (
    <div data-testid="file-check-formulas" className="check-rows">
      <MetaLine className="check-card-summary" parts={parts} />
      {differs.map((each) => (
        <FormulaRow
          key={each.blockId}
          cell={each.cell}
          name={nameOf(each)}
          state="contradicted"
          onPress={() => goTo(pages[each.blockId] ?? null, each.saved)}
        >
          {t("verify.formulas.cell", {
            cell: nameOf(each),
            ...shownPair(each.saved, each.worked, language),
          })}
        </FormulaRow>
      ))}
      {leftOut.map((each) => (
        <FormulaRow
          key={each.blockId}
          cell={each.cell}
          name={nameOf(each)}
          state="unsupported"
          onPress={() => goTo(pages[each.blockId] ?? null, each.quote)}
        >
          {t(each.more > 0 ? "verify.formulas.leftOut.more" : "verify.formulas.leftOut", {
            cell: nameOf(each),
            ...count(each.more),
            figures: list.format(
              each.figures.map((figure) => t("verify.formulas.leftOut.figure", figure)),
            ),
          })}
        </FormulaRow>
      ))}
    </div>
  );
}

function FormulaRow({
  cell,
  name,
  state,
  onPress,
  children,
}: {
  cell: string;
  name: string;
  state: ClaimMarkState;
  onPress(): void;
  children: string;
}) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="file-check-formula"
      data-cell={cell}
      className="check-row"
      aria-label={t("verify.formulas.next", { cell: name })}
      onClick={onPress}
    >
      <span className="check-row-mark">
        <ClaimMarkIcon state={state} className="mind-health-icon" />
      </span>
      <span className="check-row-text">{children}</span>
    </button>
  );
}
