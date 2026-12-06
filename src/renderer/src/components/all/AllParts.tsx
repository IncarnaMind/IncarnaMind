import type { AllItem, AllKind } from "../../allItems";
import { useT } from "../../i18n";
import { useMeetings } from "../../meetings";
import { useAppStore } from "../../store";
import { DocumentStatusLabel, NotCitedLabel, YourNoteLabel } from "../DocumentLabels";
import { ArtifactKindIcon, DocumentLineIcon, type IconProps, MicLineIcon } from "../icons";
import type { CheckWords } from "./itemWords";

const TONES: Record<CheckWords["tone"], string> = {
  checked: "bg-success-wash text-success",
  look: "bg-warning-wash text-warning",
  none: "bg-chip text-ink-secondary",
};

/**
 * An item's Check state, as a small chip: green when checked, amber when something needs a look.
 * A file the AI handed in has its check in a Note of its own, which its chip opens.
 */
export function CheckChip({ item, check }: { item: AllItem; check: CheckWords | null }) {
  const t = useT();
  if (!check) return null;
  const className = `shrink-0 rounded-sm px-1.5 text-small leading-[18px] whitespace-nowrap ${TONES[check.tone]}`;
  const checkMindId = item.ref.kind === "document" ? item.checkMindId : null;
  if (!checkMindId) {
    return (
      <span data-testid="all-check" data-tone={check.tone} className={className}>
        {check.text}
      </span>
    );
  }
  const label = t("all.check.open", { name: item.name });
  return (
    <button
      type="button"
      data-testid="all-check"
      data-tone={check.tone}
      aria-label={`${check.text} · ${label}`}
      title={label}
      onClick={() => useAppStore.getState().openMind(checkMindId)}
      className={`relative z-10 hover:underline ${className}`}
    >
      {check.text}
    </button>
  );
}

/** An item's kind as an icon: a Note, a meeting, a page, a deck, a workbook, a Word file, a PDF or a file. */
export function AllKindIcon({ kind, ...props }: IconProps & { kind: AllKind }) {
  if (kind === "note") return <ArtifactKindIcon kind="note" {...props} />;
  if (kind === "meeting") return <MicLineIcon data-kind="meeting" {...props} />;
  if (kind === "page") return <ArtifactKindIcon kind="canvas" {...props} />;
  if (kind === "pptx" || kind === "xlsx" || kind === "docx" || kind === "pdf") {
    return <ArtifactKindIcon kind="file" fileKind={kind} {...props} />;
  }
  return <DocumentLineIcon kind={kind} {...props} />;
}

/** A Document's state while it is read, or why it can't be ("Couldn't read", "File missing"), and Not cited. */
export function DocumentState({ item }: { item: AllItem }) {
  const document = useAppStore((state) =>
    item.ref.kind === "document"
      ? state.documents.find((each) => each.id === item.ref.id)
      : undefined,
  );
  if (!document) return null;
  return (
    <>
      <NotCitedLabel item={document} />
      <YourNoteLabel item={document} />
      <DocumentStatusLabel item={document} />
    </>
  );
}

/** A meeting that records now, as its Note's row showed it, in any window. */
export function RecordingDot({ item }: { item: AllItem }) {
  const t = useT();
  const recording = useMeetings((state) =>
    state.meetings.some(
      (meeting) => meeting.mindId === item.ref.id && meeting.status === "recording",
    ),
  );
  if (item.kind !== "meeting" || !recording) return null;
  return (
    <span
      role="img"
      data-testid="all-recording"
      aria-label={t("meetings.bar.recording")}
      title={t("meetings.bar.recording")}
      className="recording-dot size-1.5 shrink-0"
    />
  );
}
