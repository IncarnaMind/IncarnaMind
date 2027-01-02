import type { ReactNode } from "react";
import type { ComparedBlock, ComparedPart, MindComparison } from "../../../../core/api";
import { citationSource } from "../../../../shared/citations";
import { useT } from "../../i18n";
import { useWritingProperties } from "../../mindStyles";
import { mergeRowParts } from "./versionLabels";

function citationNumbers(rows: readonly ComparedPart[][]): number[][] {
  let count = 0;
  return rows.map((parts) => parts.map((part) => (part.kind === "text" ? 0 : ++count)));
}

/**
 * Word-by-word inline comparison between an older version and the current version, for Notes,
 * Word files, plain text, and saved web pages.
 */
export function VersionCompareBody({
  mindId,
  comparison,
}: {
  mindId?: string;
  comparison: MindComparison;
}) {
  const t = useT();
  const writing = useWritingProperties(mindId ?? "");
  const mergedRows = comparison.rows.map(mergeRowParts);
  const numbers = citationNumbers(mergedRows);
  const hasAdded = mergedRows.some((parts) => parts.some((part) => part.change === "added"));
  const hasRemoved = mergedRows.some((parts) => parts.some((part) => part.change === "removed"));
  const legendKey =
    hasAdded && hasRemoved
      ? "versions.compare.legend.both"
      : hasAdded
        ? "versions.compare.legend.added"
        : hasRemoved
          ? "versions.compare.legend.removed"
          : null;

  return (
    <div className="version-compare" data-testid="version-compare-body">
      <div className="version-compare-inner" style={mindId ? writing : undefined}>
        {comparison.changes === 0 && (
          <p className="version-compare-empty" data-testid="version-compare-empty">
            {t("versions.compare.noChanges")}
          </p>
        )}
        {comparison.changes > 0 && legendKey !== null && (
          <p className="version-compare-legend" data-testid="version-compare-legend">
            {t(legendKey)}
          </p>
        )}
        {comparison.rows.map((row, index) => {
          const sample = row.right ?? row.left;
          const parts = mergedRows[index] ?? [];
          const nums = numbers[index] ?? [];
          if (!sample) return null;
          return (
            <ComparedBlockLine
              // biome-ignore lint/suspicious/noArrayIndexKey: fresh comparison rows in order.
              key={index}
              block={sample}
              parts={parts}
              numbers={nums}
              changed={row.changed}
            />
          );
        })}
      </div>
    </div>
  );
}

const HEADINGS = ["h2", "h3", "h4", "h5", "h6"] as const;

function ComparedBlockLine({
  block,
  parts,
  numbers,
  changed,
}: {
  block: ComparedBlock;
  parts: readonly ComparedPart[];
  numbers: readonly number[];
  changed: boolean;
}) {
  const rendered = parts.map((part, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: inline parts of one comparison block in order.
    <InlinePart key={index} part={part} number={numbers[index] ?? 0} />
  ));
  switch (block.kind) {
    case "heading": {
      const Heading = HEADINGS[Math.min(Math.max(block.level, 1), HEADINGS.length) - 1] ?? "h2";
      return (
        <Heading data-changed={changed || undefined} className="version-compare-heading">
          {rendered}
        </Heading>
      );
    }
    case "quote":
      return (
        <blockquote data-changed={changed || undefined} className="version-compare-quote">
          {rendered}
        </blockquote>
      );
    case "code":
    case "math":
      return (
        <pre data-changed={changed || undefined} className="version-compare-code">
          {rendered}
        </pre>
      );
    case "rule":
      return <hr className="border-rule" />;
    case "item":
      return (
        <p
          data-changed={changed || undefined}
          style={{ paddingLeft: `${Math.max(0, block.level - 1) * 24 + 20}px` }}
        >
          {block.marker && (
            <span aria-hidden="true" className="mr-1.5 text-ink-meta">
              {block.marker}
            </span>
          )}
          {rendered}
        </p>
      );
    default:
      return <p data-changed={changed || undefined}>{rendered}</p>;
  }
}

function InlinePart({ part, number }: { part: ComparedPart; number: number }) {
  const t = useT();
  let content: ReactNode;
  if (part.kind === "text") {
    content = part.text;
  } else {
    const source =
      part.kind === "citation"
        ? citationSource({ documentName: part.work.documentName, location: part.work.location }, t)
            .text
        : part.text;
    content = (
      <span title={source} className="version-compare-citation">
        <span className="sr-only">{source}</span>
        <span aria-hidden="true">{number}</span>
      </span>
    );
  }
  if (part.change === "removed") {
    return (
      <del className="version-diff-del">
        <span className="sr-only">{t("versions.compare.removed")}</span>
        {content}
      </del>
    );
  }
  if (part.change === "added") {
    return (
      <ins className="version-diff-ins">
        <span className="sr-only">{t("versions.compare.added")}</span>
        {content}
      </ins>
    );
  }
  return <>{content}</>;
}
