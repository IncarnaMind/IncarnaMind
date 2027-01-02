import type { AllKind } from "../../allItems";
import { AllKindIcon } from "./AllKindIcon";

const pageFrame = "mx-auto h-full overflow-hidden rounded-t-[3px] border border-b-0 border-rule";

const sameTitle = (line: string, name: string): boolean =>
  line.trim().toLowerCase() === name.trim().toLowerCase();

function PreviewIcon({ kind }: { kind: AllKind }) {
  return (
    <span data-testid="all-preview-icon" className="all-preview-icon text-ink-meta/45">
      <AllKindIcon kind={kind} aria-hidden="true" />
    </span>
  );
}

/** A drawn first page of a PDF Document, kept paper-white in light and dark themes. */
export function PdfPagePicture({ src }: { src: string }) {
  return (
    <div
      data-testid="all-pdf-picture"
      className={`${pageFrame} w-[78%] bg-sheet [color-scheme:light]`}
    >
      <img src={src} alt="" className="block w-full" draggable={false} />
    </div>
  );
}

/** A small slide showing a deck's first line (paper-white in dark mode), or its icon when empty. */
export function MiniSlide({ text, kind = "pptx" }: { text: string; kind?: AllKind }) {
  const first = text.split("\n").find((line) => line.trim() !== "");
  return (
    <div
      data-testid="all-slide-preview"
      data-empty={first === undefined ? "" : undefined}
      className={`${pageFrame} flex w-[88%] items-center justify-center bg-sheet px-4 text-center text-[13px] leading-[18px] font-semibold text-ink ${first !== undefined ? "[color-scheme:light]" : ""}`}
    >
      {first ? <span className="line-clamp-3">{first}</span> : <PreviewIcon kind={kind} />}
    </div>
  );
}

/** A small page with the item's first lines, its first short line as a heading (never repeating name). */
export function MiniPage({
  text,
  name,
  kind = "note",
}: {
  text: string;
  name: string;
  kind?: AllKind;
}) {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const first = lines[0];
  const rest = first !== undefined && sameTitle(first, name) ? lines.slice(1) : lines;
  if (rest.length === 0) {
    return (
      <div
        data-testid="all-page-preview"
        data-empty=""
        className={`${pageFrame} flex w-[78%] items-center justify-center bg-sheet`}
      >
        <PreviewIcon kind={kind} />
      </div>
    );
  }
  const lead = rest[0];
  const headed = lead !== undefined && lead.length <= 90 && rest.length > 1;
  const body = headed ? rest.slice(1) : rest;
  return (
    <div
      data-testid="all-page-preview"
      className={`${pageFrame} w-[78%] bg-sheet px-4 pt-3.5 text-[9px] leading-[14px] text-ink-secondary ${kind === "docx" ? "[color-scheme:light]" : ""}`}
    >
      {headed && (
        <b className="mb-1 line-clamp-2 text-[11px] leading-[15px] font-semibold text-ink">
          {lead}
        </b>
      )}
      {body.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: preview lines never reorder.
        <p key={index} className="mb-1">
          {line}
        </p>
      ))}
    </div>
  );
}

const MAX_SHEET_COLUMNS = 4;
const MAX_SHEET_ROWS = 12;

/** Parses tab- or pipe-separated sheet text into at most four columns so words stay legible. */
export function sheetPreviewRows(text: string): { rows: string[][]; columns: number } {
  const rows = text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(0, MAX_SHEET_ROWS)
    .map((line) => line.split(/\t| \| /).slice(0, MAX_SHEET_COLUMNS));
  const columns = Math.min(MAX_SHEET_COLUMNS, Math.max(2, ...rows.map((row) => row.length)));
  return { rows, columns };
}

/** A small sheet grid showing a workbook or CSV's first rows in their own columns (up to four). */
export function MiniSheet({ text, kind = "xlsx" }: { text: string; kind?: AllKind }) {
  const { rows, columns } = sheetPreviewRows(text);
  if (rows.length === 0) {
    return (
      <div
        data-testid="all-sheet-preview"
        data-empty=""
        className={`${pageFrame} flex w-[88%] items-center justify-center bg-sheet`}
      >
        <PreviewIcon kind={kind} />
      </div>
    );
  }
  return (
    <div
      data-testid="all-sheet-preview"
      data-columns={columns}
      className={`${pageFrame} w-[88%] bg-sheet text-[9px] leading-[15px] text-ink-secondary [color-scheme:light]`}
    >
      {rows.map((row, r) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: preview rows never reorder.
          key={r}
          data-sheet-row={r}
          className={`grid border-b border-rule ${r === 0 ? "font-semibold text-ink" : ""}`}
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: columns }, (_, c) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: preview cells never reorder.
            <span key={c} data-sheet-cell={c} className="truncate border-r border-rule px-1.5">
              {row[c] ?? "\u00a0"}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
