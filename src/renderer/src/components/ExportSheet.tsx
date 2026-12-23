import { type ReactNode, useRef } from "react";
import type { DocumentKind, ExportFormat } from "../../../core/api";
import { EXPORT_OPTIONS_FORMATS, FORMAT_LABELS } from "../exports";
import { useT } from "../i18n";
import { ChevronDownLineIcon, DocumentLineIcon } from "./icons";
import { ruledListClass } from "./ui";
import { useScrollFade } from "./useScrollFade";

const ICON_KIND: Readonly<Record<ExportFormat, DocumentKind>> = {
  docx: "docx",
  pdf: "pdf",
  "source-pack": "pdf",
  html: "web",
  "share-page": "web",
  markdown: "markdown",
};

/** A ruled row of a sheet: its words on the left, its control on the right. */
export const exportRowClass =
  "flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2";

export function FormatIcon({ format }: { format: ExportFormat }) {
  return <DocumentLineIcon kind={ICON_KIND[format]} className="shrink-0" />;
}

export function ExportSheetBody({ testId, children }: { testId: string; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  useScrollFade(frame);
  return (
    <div
      ref={frame}
      data-testid={testId}
      className="scroll-fade thin-scrollbar relative mx-5 min-h-0 overflow-y-auto px-1"
    >
      <div className={ruledListClass}>{children}</div>
    </div>
  );
}

export function SelectArrow() {
  return (
    <ChevronDownLineIcon
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-meta"
    />
  );
}

export function FormatField({
  id,
  format,
  formats = EXPORT_OPTIONS_FORMATS,
  onChange,
}: {
  id: string;
  format: ExportFormat;
  formats?: readonly ExportFormat[];
  onChange: (format: ExportFormat) => void;
}) {
  const t = useT();
  return (
    <span className="relative flex shrink-0">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-ink-secondary"
      >
        <FormatIcon format={format} />
      </span>
      <select
        id={id}
        data-testid="export-format"
        value={format}
        onChange={(event) => onChange(event.target.value as ExportFormat)}
        className="h-8 w-52 max-w-full appearance-none rounded-sm border border-rule-strong bg-sheet pr-8 pl-8 text-ui text-ink focus:border-accent"
      >
        {formats.map((each) => (
          <option key={each} value={each}>
            {t(FORMAT_LABELS[each])}
          </option>
        ))}
      </select>
      <SelectArrow />
    </span>
  );
}
