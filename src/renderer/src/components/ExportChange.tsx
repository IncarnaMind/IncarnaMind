import { useEffect, useId, useRef } from "react";
import { answerCheckComments, answerTrackEdits } from "../exportRewrites";
import type { ExportResult } from "../exports";
import { useT } from "../i18n";
import { CitationPlaceLine } from "./CitationPlace";
import { MarkAiTextLine } from "./MarkAiText";
import { buttonStyle } from "./ui";

type Changing = Extract<ExportResult, { state: "saved" }>["changing"];

/**
 * Change, under the Saved line (#1945): the choices that made this file, one line each, and
 * each answer writes the file again with it. Focus goes to the first answer so the keys reach
 * it, and back to where the User was when the choices close.
 */
export function ExportChange({
  mindId,
  format,
  changing,
}: {
  mindId: string;
  format: "docx" | "pdf";
  changing: NonNullable<Changing>;
}) {
  const t = useT();
  const rows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    return () => {
      if (before instanceof HTMLElement && document.activeElement === document.body) {
        before.focus();
      }
    };
  }, []);
  const asking = `${changing.mark ? "mark" : ""} ${changing.places ? "place" : ""} ${changing.comments ? "comments" : ""} ${changing.edits ? "edits" : ""}`;
  useEffect(() => {
    if (asking) rows.current?.querySelector("button")?.focus();
  }, [asking]);
  return (
    <div ref={rows} data-testid="export-change" className="flex min-w-0 flex-col gap-1">
      {changing.mark && <MarkAiTextLine mindId={mindId} format={format} />}
      {changing.places && (
        <CitationPlaceLine mindId={mindId} format={format} count={changing.places} />
      )}
      {changing.comments && (
        <ChoiceLine
          of="comments"
          question={t("export.checkComments.ask")}
          answers={[
            ["add", t("export.checkComments.add"), () => answerCheckComments(mindId, true)],
            ["leave", t("export.checkComments.leave"), () => answerCheckComments(mindId, false)],
          ]}
        />
      )}
      {changing.edits && (
        <ChoiceLine
          of="edits"
          question={t("export.trackChanges.ask")}
          answers={[
            ["track", t("export.trackChanges.track"), () => answerTrackEdits(mindId, true)],
            ["plain", t("export.trackChanges.plain"), () => answerTrackEdits(mindId, false)],
          ]}
        />
      )}
    </div>
  );
}

/** A question about this Word file with its answers, one click each: the same file is written again (#110). */
function ChoiceLine({
  of,
  question,
  answers,
}: {
  of: string;
  question: string;
  answers: readonly [name: string, label: string, pick: () => Promise<void>][];
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
      <p
        id={`${id}-question`}
        data-testid={`export-${of}-question`}
        className="min-w-0 text-ui leading-5 text-ink-secondary"
      >
        {question}
      </p>
      <span className="flex shrink-0 gap-2">
        {answers.map(([name, label, pick]) => (
          <button
            key={name}
            type="button"
            data-testid={`export-${of}-${name}`}
            aria-describedby={`${id}-question`}
            onClick={() => void pick()}
            className={buttonStyle("secondary", "sm")}
          >
            {label}
          </button>
        ))}
      </span>
    </div>
  );
}
