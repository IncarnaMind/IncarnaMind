import type { Document, DocumentStatus } from "../../../core/api";
import type { MessageKey } from "../../../shared/i18n";
import { documentStatusText } from "../documentStatus";
import { useLanguage, useT } from "../i18n";
import { fileStatusLabel } from "../linkedFolders";
import { scanWords } from "../scanStatus";

/** A Document's status as its row's end shows it: nothing once it's ready. */
const shortStatusMessages: Record<DocumentStatus, MessageKey | null> = {
  queued: "documents.statusShort.queued",
  extracting: "documents.statusShort.extracting",
  "waiting-for-model": "documents.statusShort.waiting",
  embedding: "documents.statusShort.embedding",
  ready: null,
  failed: "documents.statusShort.failed",
  "no-text": "documents.statusShort.noText",
};

export function NotCitedLabel({ item }: { item: Pick<Document, "notCited" | "handedBy"> }) {
  const t = useT();
  if (!item.notCited) return null;
  return (
    <span
      data-testid="document-not-cited"
      title={
        item.handedBy === null
          ? t("evidence.notCited.hint")
          : t("evidence.notCited.handedHint", { agent: item.handedBy })
      }
      className="shrink-0 text-small text-ink-meta"
    >
      {t("evidence.notCited.label")}
    </span>
  );
}

/** Which agent cited a file from outside the Library by its path (#3509), beside it. */
export function CitedByLabel({ item }: { item: Pick<Document, "citedBy"> }) {
  const t = useT();
  if (item.citedBy === null) return null;
  return (
    <span
      data-testid="document-cited-by"
      title={t("library.citedBy.hint", { agent: item.citedBy })}
      className="min-w-0 shrink truncate text-small text-ink-meta"
    >
      {t("library.citedBy.label", { agent: item.citedBy })}
    </span>
  );
}

/** "Your note" beside a Document that is a snapshot of a Mind (#335). */
export function YourNoteLabel({ item }: { item: Pick<Document, "yourNote"> }) {
  const t = useT();
  if (!item.yourNote) return null;
  return (
    <span
      data-testid="document-your-note"
      title={t("mind.yourNote")}
      className="shrink-0 text-small text-ink-meta"
    >
      {t("mind.yourNote")}
    </span>
  );
}

/**
 * The status at a row's end: "Missing" or "Unavailable" when its file isn't
 * where it was (that comes first: it's what the User can act on), "38%"
 * while it's embedded, "Failed" if it failed, nothing once it's ready, not
 * even for a screen reader (#2870). Its full words (and a failure's message)
 * are its tooltip, and what a screen reader reads.
 */
export function DocumentStatusLabel({ item }: { item: Document }) {
  const t = useT();
  const language = useLanguage();
  const fileState = fileStatusLabel(item.fileStatus);
  if (fileState) {
    return (
      <span
        data-testid="document-status"
        data-file-status={item.fileStatus}
        title={t(fileState.full)}
        className="min-w-0 shrink truncate text-small text-ink-meta"
      >
        <span aria-hidden="true">{t(fileState.short)}</span>
        <span className="sr-only">{t(fileState.full)}</span>
      </span>
    );
  }
  // Its scanned pages being read, or some that couldn't be (#397).
  const scanning = scanWords(item, t);
  const unread = item.status === "failed" && item.failure?.reason === "pages-unread";
  const full = documentStatusText(item, t, language, scanning?.full ?? null);
  const percent = Math.floor((item.progress ?? 0) * 100);
  const shortKey = unread
    ? item.kind === "image"
      ? "documents.statusShort.pictureUnread"
      : "documents.statusShort.pagesUnread"
    : shortStatusMessages[item.status];
  // Its text can be used while its scanned pages are read: the row says that instead (#3289).
  const short = item.stillReading
    ? scanning?.short
    : shortKey && (scanning?.short ?? t(shortKey, { percent }));
  const title = item.failure?.message ? `${full}\n${item.failure.message}` : full;
  if (!short) return null;
  return (
    <span
      data-testid="document-status"
      title={title}
      className="flex shrink-0 items-center gap-1.5 text-small text-ink-meta"
    >
      {item.status === "failed" && !unread && (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-attention" />
      )}
      <span aria-hidden="true">{short}</span>
      <span className="sr-only">{full}</span>
    </span>
  );
}
