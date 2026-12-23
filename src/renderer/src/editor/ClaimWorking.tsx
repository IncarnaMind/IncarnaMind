import type { ClaimCalculation } from "../../../core/api";
import { citedSpeakers, shownDocumentName } from "../../../shared/citations";
import { formulaText } from "../../../shared/formula";
import { citationLocation, formatLocation } from "../../../shared/locations";
import { useT } from "../i18n";
import { openCited } from "../openCited";
import { useAppStore } from "../store";
import { useReadableQuote } from "./citationScan";
import { useCitedOrigin } from "./mindContext";

/**
 * A figure the check worked out (#707): how ("£1,234m ÷ £942m = 1.31x"),
 * what the sentence says when they differ, and each input's Citation, which
 * opens its Document at the quote. "Calculated", never "verified" (ADR-0021).
 */
export function Working({
  calculation,
  onOpen,
}: {
  calculation: ClaimCalculation;
  onOpen(): void;
}) {
  const t = useT();
  const documents = useAppStore((store) => store.documents);
  const { figure } = calculation;
  const byName = new Map(figure.inputs.map((input) => [input.name.toLowerCase(), input]));
  const { workbook } = figure;
  const changes = (workbook?.changes ?? []).flatMap((change) => {
    const input = byName.get(change.input.toLowerCase());
    return input ? [{ change, input }] : [];
  });
  const working = workbook
    ? `${workbook.cell.sheet}!${workbook.cell.ref} = ${workbook.cell.formula}`
    : formulaText(figure.formula, (name) => byName.get(name.toLowerCase())?.number.chars ?? null);
  return (
    <div data-testid="claim-working" className="claim-card-working">
      <p className="citation-card-note">{t("claim.calculated.title")}</p>
      <p data-testid="claim-figure" className="claim-card-figure">
        {working} = {figure.shown}
      </p>
      {changes.map(({ change, input }) =>
        input.cell ? (
          <p key={change.input} className="claim-card-says">
            {t("figures.workbook.change", {
              input: input.label,
              cell: `${input.cell.sheet ?? ""}!${input.cell.ref}`,
              from: input.number.chars,
              to: change.shown,
            })}
          </p>
        ) : null,
      )}
      {!calculation.agrees && (
        <p data-testid="claim-stated" className="claim-card-says">
          {t(
            calculation.relation
              ? `claim.calculated.stated.${calculation.relation}`
              : "claim.calculated.stated",
            { stated: calculation.stated },
          )}
        </p>
      )}
      <ul aria-label={t("claim.calculated.inputs")} className="claim-card-inputs">
        {figure.inputs.map((input) => (
          <li key={input.name}>
            <WorkingInput input={input} documents={documents} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function WorkingInput({
  input,
  documents,
  onOpen,
}: {
  input: ClaimCalculation["figure"]["inputs"][number];
  documents: ReturnType<typeof useAppStore.getState>["documents"];
  onOpen(): void;
}) {
  const origin = useCitedOrigin();
  const t = useT();
  const quote = useReadableQuote(input.citation);
  const location = citationLocation(input.citation);
  const where = location
    ? formatLocation(location, t, {
        speakers: citedSpeakers(input.citation, documents),
        quote: input.citation.quote,
      })
    : null;
  const source = [
    shownDocumentName(input.citation, documents),
    where,
    input.number.value < 0 ? t("claim.calculated.negative") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      data-testid="claim-input"
      className="claim-card-input"
      title={quote}
      onClick={() => {
        void openCited(input.citation, { origin, check: "found", withQuote: true, label: where });
        onOpen();
      }}
    >
      <span className="claim-card-input-figure">
        {input.label ? `${input.label}: ` : ""}
        {input.number.chars}
      </span>
      <span className="claim-card-input-source">{source}</span>
    </button>
  );
}
