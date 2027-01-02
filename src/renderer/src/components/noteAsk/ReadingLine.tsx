import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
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

const VIRTUAL_THRESHOLD = 40;
const VIRTUAL_ROW_PX = 22;
const VIRTUAL_VIEWPORT_PX = 280;
const VIRTUAL_OVERSCAN = 6;

const openReadingDocument = (documentId: string) => {
  void useAppStore
    .getState()
    .openDocument({ documentId })
    .catch(useAppStore.getState().reportError);
};

const ReadingDocRow = memo(function ReadingDocRow({
  documentId,
  name,
  canOpen,
  viaCode,
  openTitle,
  viaCodeLabel,
}: {
  documentId: string;
  name: string;
  canOpen: boolean;
  viaCode: boolean;
  openTitle: string;
  viaCodeLabel: string;
}) {
  return (
    <li className="note-column-reading-item">
      {canOpen ? (
        <button
          type="button"
          data-testid="note-column-reading-doc"
          data-document-id={documentId}
          title={openTitle}
          onClick={() => openReadingDocument(documentId)}
          className="note-column-reading-doc"
        >
          <span className="truncate">{name}</span>
        </button>
      ) : (
        <span className="note-column-reading-doc-plain truncate">{name}</span>
      )}
      {viaCode && <span className="note-column-reading-meta">{viaCodeLabel}</span>}
    </li>
  );
});

const ReadingUnreadableRow = memo(function ReadingUnreadableRow({
  name,
  reasonLabel,
}: {
  name: string;
  reasonLabel: string;
}) {
  return (
    <li className="note-column-reading-item">
      <span className="note-column-reading-doc-plain truncate">{name}</span>
      <span className="note-column-reading-meta">{reasonLabel}</span>
    </li>
  );
});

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

type FlatRow =
  | { kind: "group"; key: string; groupKey: string; label: string }
  | { kind: "doc"; key: string; doc: NoteReadDocument }
  | { kind: "unreadable"; key: string; doc: NoteUnreadableDocument };

const ReadingDocumentList = memo(function ReadingDocumentList({
  listId,
  groups,
}: {
  listId: string;
  groups: readonly ReadingGroup[];
}) {
  const t = useT();
  const liveDocs = useAppStore((state) => state.documents);
  const liveIds = useMemo(() => new Set(liveDocs.map((doc) => doc.id)), [liveDocs]);
  const viaCodeLabel = t("noteColumn.reading.viaCode");
  const flatRows = useMemo<FlatRow[]>(() => {
    const out: FlatRow[] = [];
    for (const group of groups) {
      out.push({ kind: "group", key: `g:${group.key}`, groupKey: group.key, label: group.label });
      for (const doc of group.docs ?? []) {
        out.push({ kind: "doc", key: `d:${group.key}:${doc.documentId}`, doc });
      }
      for (const doc of group.unreadable ?? []) {
        out.push({ kind: "unreadable", key: `u:${group.key}:${doc.documentId}`, doc });
      }
    }
    return out;
  }, [groups]);
  const [scrollTop, setScrollTop] = useState(0);
  const virtual = flatRows.length > VIRTUAL_THRESHOLD;

  if (virtual) {
    const start = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_PX) - VIRTUAL_OVERSCAN);
    const visibleCount = Math.ceil(VIRTUAL_VIEWPORT_PX / VIRTUAL_ROW_PX) + VIRTUAL_OVERSCAN * 2;
    const end = Math.min(flatRows.length, start + visibleCount);
    const topPad = start * VIRTUAL_ROW_PX;
    const bottomPad = Math.max(0, (flatRows.length - end) * VIRTUAL_ROW_PX);
    return (
      <div
        id={listId}
        data-testid="note-column-reading-list"
        data-virtual=""
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className="note-column-reading-list note-column-reading-list--virtual thin-scrollbar"
      >
        <ul className="note-column-reading-items">
          {topPad > 0 && <li aria-hidden="true" style={{ height: topPad }} />}
          {flatRows.slice(start, end).map((row) => {
            if (row.kind === "group") {
              return (
                <li key={row.key} className="note-column-reading-group" data-group={row.groupKey}>
                  <div className="note-column-reading-group-label">{row.label}</div>
                </li>
              );
            }
            if (row.kind === "doc") {
              return (
                <ReadingDocRow
                  key={row.key}
                  documentId={row.doc.documentId}
                  name={row.doc.name}
                  canOpen={liveIds.has(row.doc.documentId)}
                  viaCode={row.doc.via === "code"}
                  openTitle={t("noteColumn.reading.openDocument", { name: row.doc.name })}
                  viaCodeLabel={viaCodeLabel}
                />
              );
            }
            return (
              <ReadingUnreadableRow
                key={row.key}
                name={row.doc.name}
                reasonLabel={t(`noteColumn.reading.reason.${row.doc.reason}`)}
              />
            );
          })}
          {bottomPad > 0 && <li aria-hidden="true" style={{ height: bottomPad }} />}
        </ul>
      </div>
    );
  }

  return (
    <div id={listId} data-testid="note-column-reading-list" className="note-column-reading-list">
      {groups.map((group) => (
        <div key={group.key} className="note-column-reading-group" data-group={group.key}>
          <div className="note-column-reading-group-label">{group.label}</div>
          <ul className="note-column-reading-items">
            {group.docs?.map((doc) => (
              <ReadingDocRow
                key={doc.documentId}
                documentId={doc.documentId}
                name={doc.name}
                canOpen={liveIds.has(doc.documentId)}
                viaCode={doc.via === "code"}
                openTitle={t("noteColumn.reading.openDocument", { name: doc.name })}
                viaCodeLabel={viaCodeLabel}
              />
            ))}
            {group.unreadable?.map((doc) => (
              <ReadingUnreadableRow
                key={doc.documentId}
                name={doc.name}
                reasonLabel={t(`noteColumn.reading.reason.${doc.reason}`)}
              />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
});

/**
 * One short line under a reply saying how many Documents were read in full and how many were left
 * out, expanding on press to name the unread ones first (#3977).
 */
export const ReadingLine = memo(function ReadingLine({
  reading,
}: {
  reading: NoteTurnReading | null | undefined;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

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

  const groups = useMemo(() => (reading ? readingGroups(reading, t) : []), [reading, t]);
  const summary = useMemo(() => (reading ? readingSummary(reading, t) : ""), [reading, t]);

  if (!reading || !shouldShowReadingLine(reading)) return null;

  const incomplete =
    hasUnreadDocuments(reading) ||
    (reading.kind !== "open" &&
      reading.kind !== "unknown" &&
      (reading.total ?? 0) === 0 &&
      (reading.unreadable?.length ?? 0) > 0);
  const hasDetails = groups.length > 0;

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
          <span className="note-column-reading-text">{summary}</span>
          <ChevronRightLineIcon
            className={`answer-steps-icon ${open ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
        </button>
      ) : (
        <span className="answer-steps-line note-column-reading-toggle">
          <span className="note-column-reading-text">{summary}</span>
        </span>
      )}
      {open && hasDetails && <ReadingDocumentList listId={listId} groups={groups} />}
    </div>
  );
});
