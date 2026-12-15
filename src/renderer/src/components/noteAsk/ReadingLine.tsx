import { useEffect, useId, useRef, useState } from "react";
import type {
  NoteReadDocument,
  NoteTurnReading,
  NoteUnreadableDocument,
} from "../../../../core/api";
import { hasUnreadDocuments, shouldShowReadingLine } from "../../../../shared/readingCoverage";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { ChevronRightLineIcon } from "../icons";

type Translate = ReturnType<typeof useT>;

function readingSummary(reading: NoteTurnReading, t: Translate): string {
  if (reading.kind === "unknown") return t("noteColumn.reading.unknown");
  const details: string[] = [];
  if (reading.partial > 0)
    details.push(t("noteColumn.reading.partial", { count: reading.partial }));
  if (reading.searched > 0) {
    details.push(t("noteColumn.reading.searched", { count: reading.searched }));
  }
  if (reading.kind !== "open" && reading.total !== null) {
    if (reading.total === 0) {
      const count = reading.unreadable?.length ?? 0;
      return t(
        count === 1
          ? "noteColumn.reading.unreadableOnly.one"
          : "noteColumn.reading.unreadableOnly.other",
        { count },
      );
    }
    if (reading.read === reading.total) {
      return t("noteColumn.reading.all", { total: reading.total });
    }
    if (reading.untouched > 0) {
      details.push(t("noteColumn.reading.untouched", { count: reading.untouched }));
    }
    const head = t("noteColumn.reading.some", { read: reading.read, total: reading.total });
    return details.length > 0 ? `${head} · ${details.join(" · ")}` : head;
  }
  if (reading.read > 0) {
    const head = t(
      reading.read === 1 ? "noteColumn.reading.openRead.one" : "noteColumn.reading.openRead.other",
      { count: reading.read },
    );
    return details.length > 0 ? `${head} · ${details.join(" · ")}` : head;
  }
  if (reading.partial > 0) {
    const head = t(
      reading.partial === 1
        ? "noteColumn.reading.openPartial.one"
        : "noteColumn.reading.openPartial.other",
      { count: reading.partial },
    );
    const searchedOnly =
      reading.searched > 0 ? [t("noteColumn.reading.searched", { count: reading.searched })] : [];
    return searchedOnly.length > 0 ? `${head} · ${searchedOnly.join(" · ")}` : head;
  }
  return t(
    reading.searched === 1
      ? "noteColumn.reading.openSearched.one"
      : "noteColumn.reading.openSearched.other",
    { count: reading.searched },
  );
}

interface ReadingGroup {
  key: string;
  label: string;
  docs?: readonly NoteReadDocument[];
  unreadable?: readonly NoteUnreadableDocument[];
}

function readingGroups(reading: NoteTurnReading, t: Translate): ReadingGroup[] {
  const byState = (state: NoteReadDocument["state"]) =>
    reading.documents.filter((doc) => doc.state === state);
  const groups: ReadingGroup[] = [];
  const untouched = byState("untouched");
  if (untouched.length > 0) {
    groups.push({
      key: "untouched",
      label: t("noteColumn.reading.group.untouched"),
      docs: untouched,
    });
  }
  const searched = byState("searched");
  if (searched.length > 0) {
    groups.push({ key: "searched", label: t("noteColumn.reading.group.searched"), docs: searched });
  }
  const partial = byState("partial");
  if (partial.length > 0) {
    groups.push({ key: "partial", label: t("noteColumn.reading.group.partial"), docs: partial });
  }
  if (reading.unreadable && reading.unreadable.length > 0) {
    groups.push({
      key: "unreadable",
      label: t("noteColumn.reading.group.unreadable"),
      unreadable: reading.unreadable,
    });
  }
  const read = byState("read");
  if (read.length > 0) {
    groups.push({ key: "read", label: t("noteColumn.reading.group.read"), docs: read });
  }
  const earlier = byState("earlier");
  if (earlier.length > 0) {
    groups.push({ key: "earlier", label: t("noteColumn.reading.group.earlier"), docs: earlier });
  }
  if (reading.alsoRead && reading.alsoRead.length > 0) {
    groups.push({
      key: "alsoRead",
      label: t("noteColumn.reading.group.alsoRead"),
      docs: reading.alsoRead,
    });
  }
  return groups;
}

/**
 * One short line under a reply saying how many Documents were read in full and how many were left
 * out, expanding on press to name the unread ones first (#3977).
 */
export function ReadingLine({ reading }: { reading: NoteTurnReading | null | undefined }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const liveDocs = useAppStore((state) => state.documents);

  useEffect(() => {
    if (!open) return;
    const node = rootRef.current;
    if (!node) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      toggleRef.current?.focus();
    };
    node.addEventListener("keydown", onKeyDown);
    return () => node.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!reading || !shouldShowReadingLine(reading)) return null;

  const incomplete =
    hasUnreadDocuments(reading) ||
    (reading.kind !== "open" &&
      reading.kind !== "unknown" &&
      (reading.total ?? 0) === 0 &&
      (reading.unreadable?.length ?? 0) > 0);
  const groups = readingGroups(reading, t);
  const hasDetails = groups.length > 0;
  const liveIds = new Set(liveDocs.map((doc) => doc.id));

  return (
    <div
      ref={rootRef}
      data-testid="note-column-reading"
      data-incomplete={incomplete ? "" : undefined}
      className={`note-column-reading${incomplete ? " note-column-reading-incomplete" : ""}`}
    >
      {hasDetails ? (
        <button
          ref={toggleRef}
          type="button"
          data-testid="note-column-reading-toggle"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((was) => !was)}
          className="answer-steps-line note-column-reading-toggle"
        >
          <span className="note-column-reading-text">{readingSummary(reading, t)}</span>
          <ChevronRightLineIcon
            className={`answer-steps-icon ${open ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
        </button>
      ) : (
        <span className="answer-steps-line note-column-reading-toggle">
          <span className="note-column-reading-text">{readingSummary(reading, t)}</span>
        </span>
      )}
      {open && hasDetails && (
        <div
          id={listId}
          data-testid="note-column-reading-list"
          className="note-column-reading-list"
        >
          {groups.map((group) => (
            <div key={group.key} className="note-column-reading-group" data-group={group.key}>
              <div className="note-column-reading-group-label">{group.label}</div>
              <ul className="note-column-reading-items">
                {group.docs?.map((doc) => {
                  const canOpen = liveIds.has(doc.documentId);
                  return (
                    <li key={doc.documentId} className="note-column-reading-item">
                      {canOpen ? (
                        <button
                          type="button"
                          data-testid="note-column-reading-doc"
                          data-document-id={doc.documentId}
                          title={t("noteColumn.reading.openDocument", { name: doc.name })}
                          onClick={() =>
                            void useAppStore
                              .getState()
                              .openDocument({ documentId: doc.documentId })
                              .catch(useAppStore.getState().reportError)
                          }
                          className="note-column-reading-doc"
                        >
                          <span className="truncate">{doc.name}</span>
                        </button>
                      ) : (
                        <span className="note-column-reading-doc-plain truncate">{doc.name}</span>
                      )}
                      {doc.via === "code" && (
                        <span className="note-column-reading-meta">
                          {t("noteColumn.reading.viaCode")}
                        </span>
                      )}
                    </li>
                  );
                })}
                {group.unreadable?.map((doc) => (
                  <li key={doc.documentId} className="note-column-reading-item">
                    <span className="note-column-reading-doc-plain truncate">{doc.name}</span>
                    <span className="note-column-reading-meta">
                      {t(`noteColumn.reading.reason.${doc.reason}`)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
