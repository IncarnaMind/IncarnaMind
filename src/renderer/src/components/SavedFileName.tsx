import type { ReactNode } from "react";
import { useT } from "../i18n";

/** A part of the Saved line after the name: its words, and the one action those words offer. */
interface SavedPart {
  testId: string;
  text: string;
  /** Shown in the words' place, when a part is more than words. */
  shown?: ReactNode;
  action?: { label: string; testId: string; onClick(): void };
}

export type SavedWithFile = readonly SavedPart[];

/**
 * "Saved “Tides.pdf” in Documents › IncarnaMind", the file's name in the ink; then what went
 * into the file, each part after a "·" that a wrapped line leaves off its start:
 * "Saved “Tides.docx” in Exports · 2 check comments". Each part keeps the room of its "·" on
 * every line, so none of its wrapped lines starts in the clipped margin.
 */
export function SavedName({
  name,
  withCsv,
  folder,
  withFile,
  children,
}: {
  name: string;
  withCsv: boolean;
  folder: string;
  withFile: SavedWithFile;
  children?: ReactNode;
}) {
  const t = useT();
  const said = t(withCsv ? "export.record.doneIn" : "export.doneIn", { name: "\u0000", folder });
  const [before = "", after = ""] = said.split("\u0000");
  const saved = (
    <span data-testid="export-saved" className="min-w-0 break-words">
      {before}
      <span className="text-ink">{name}</span>
      {after}
    </span>
  );
  if (withFile.length === 0 && !children) return saved;
  return (
    <span className="block min-w-0 grow overflow-hidden">
      <span className="-ml-4 flex flex-wrap">
        <span className="block max-w-full pl-4">{saved}</span>
        {withFile.map(({ testId, text, shown, action }) => (
          <FilePart key={`${testId}:${text}`} testId={testId}>
            {shown ?? text}
            {action && (
              <>
                <span
                  aria-hidden="true"
                  className="inline-block w-4 text-center text-ink-placeholder"
                >
                  ·
                </span>
                <button
                  type="button"
                  data-testid={action.testId}
                  onClick={action.onClick}
                  className="text-ink-secondary hover:text-ink hover:underline"
                >
                  {action.label}
                </button>
              </>
            )}
          </FilePart>
        ))}
        {children && <FilePart>{children}</FilePart>}
      </span>
    </span>
  );
}

function FilePart({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <span className="block max-w-full break-words pl-4">
      <span aria-hidden="true" className="-ml-4 inline-block w-4 text-center text-ink-placeholder">
        ·
      </span>
      <span data-testid={testId}>{children}</span>
    </span>
  );
}
