import type { ReactNode } from "react";
import type { SourceUnit } from "../../../core/documents/formats/text";
import type { TextRange } from "../../../shared/quoteMatch";
import type { AnnotationRange } from "./annotationMarks";
import { Slice } from "./MarkdownBlocks";

/**
 * A file's text as written, each Unit in a span the viewer can scroll to; a
 * Markdown file's sections also carry their heading's index, for the outline.
 */
export function PlainText({
  source,
  units,
  highlight,
  annotations,
  headings,
}: {
  source: string;
  units: readonly SourceUnit[];
  highlight: readonly TextRange[];
  annotations: readonly AnnotationRange[];
  headings: ReadonlyMap<number, number> | null;
}) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const unit of units) {
    if (unit.start > at) {
      parts.push(
        <Slice
          key={`gap${at}`}
          source={source}
          start={at}
          end={unit.start}
          highlight={highlight}
          annotations={annotations}
        />,
      );
    }
    parts.push(
      <span
        key={unit.page}
        data-unit={unit.page}
        data-area-unit={unit.page}
        data-heading={headings?.get(unit.page)}
      >
        <Slice
          source={source}
          start={unit.start}
          end={unit.end}
          highlight={highlight}
          annotations={annotations}
        />
      </span>,
    );
    at = unit.end;
  }
  parts.push(
    <Slice
      key={`gap${at}`}
      source={source}
      start={at}
      end={source.length}
      highlight={highlight}
      annotations={annotations}
    />,
  );
  return <>{parts}</>;
}
