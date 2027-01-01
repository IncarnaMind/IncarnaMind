import { useEffect, useState } from "react";
import type { DocumentText } from "../../../core/api";
import { formatLocation, unitLocation } from "../../../shared/locations";
import { core } from "../core";
import { logCaught } from "../errorLog";
import { describeError } from "../errors";
import { useT } from "../i18n";

/** The text kept of a Document whose file can't be read now, so what it says is still there to read. */
export function HeldText({ documentId }: { documentId: string }) {
  const t = useT();
  const [pages, setPages] = useState<DocumentText["pages"]>([]);
  useEffect(() => {
    let current = true;
    setPages([]);
    core.readDocumentText(documentId).then(
      (text) => {
        if (current) setPages(text.pages.filter((page) => page.text.trim() !== ""));
      },
      (error: unknown) => {
        if (current && describeError(error).className !== "NotFoundError") logCaught(error);
      },
    );
    return () => {
      current = false;
    };
  }, [documentId]);
  if (pages.length === 0) return null;
  return (
    <div data-testid="viewer-held-text" className="space-y-3 select-text">
      <p className="text-ui text-ink-meta">{t("viewer.cited.textOnly")}</p>
      <article className="viewer-page viewer-text-page">
        <div className="space-y-6">
          {pages.map((page) => {
            const place = unitLocation(page);
            return (
              <section
                key={page.page}
                className="[contain-intrinsic-size:auto_600px] [content-visibility:auto]"
              >
                {place && (
                  <p className="mb-2 font-sans text-small text-ink-meta">
                    {formatLocation(place, t)}
                  </p>
                )}
                <pre className="document-plain">{page.text}</pre>
              </section>
            );
          })}
        </div>
      </article>
    </div>
  );
}
