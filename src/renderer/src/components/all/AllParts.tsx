import type { Document } from "../../../../core/api";
import type { AllItem, AllKind } from "../../allItems";
import { useT } from "../../i18n";
import { fileStatusLabel } from "../../linkedFolders";
import { useMeetings } from "../../meetings";
import { useAppStore } from "../../store";
import { DocumentStatusLabel, NotCitedLabel, YourNoteLabel } from "../DocumentLabels";
import {
  ArtifactKindIcon,
  DocumentLineIcon,
  GlobeLineIcon,
  type IconProps,
  ImageLineIcon,
  MicLineIcon,
} from "../icons";
import type { CheckWords } from "./itemWords";

const TONES: Record<CheckWords["tone"], string> = {
  checked: "bg-success-wash text-success",
  checking: "bg-chip text-ink-secondary",
  look: "bg-warning-wash text-warning",
};

/** An item's Check state, as a small chip: green when checked, amber when something needs a look. */
export function CheckChip({ check }: { check: CheckWords | null }) {
  if (!check) return null;
  return (
    <span
      data-testid="all-check"
      data-tone={check.tone}
      className={`inline-flex shrink-0 items-center gap-1 rounded-sm px-1.5 text-small leading-[18px] whitespace-nowrap ${TONES[check.tone]}`}
    >
      {check.tone === "checking" && (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />
      )}
      {check.text}
    </span>
  );
}

type KindMarkTone =
  | "pdf"
  | "web"
  | "word"
  | "deck"
  | "workbook"
  | "page"
  | "meeting"
  | "note"
  | "file";

const KIND_MARK_CLASS: Record<KindMarkTone, string> = {
  pdf: "bg-kind-pdf text-kind-pdf-ink",
  web: "bg-kind-web text-kind-web-ink",
  word: "bg-kind-word text-kind-word-ink",
  deck: "bg-kind-deck text-kind-deck-ink",
  workbook: "bg-kind-workbook text-kind-workbook-ink",
  page: "bg-kind-page text-kind-page-ink",
  meeting: "bg-kind-meeting text-kind-meeting-ink",
  note: "bg-kind-note text-kind-note-ink",
  file: "bg-kind-file text-kind-file-ink",
};

export function kindMarkTone(kind: AllKind): KindMarkTone {
  if (kind === "pdf") return "pdf";
  if (kind === "web" || kind === "html") return "web";
  if (kind === "docx" || kind === "rtf") return "word";
  if (kind === "pptx") return "deck";
  if (kind === "xlsx" || kind === "csv") return "workbook";
  if (kind === "page" || kind === "image") return "page";
  if (kind === "meeting" || kind === "transcript") return "meeting";
  if (kind === "note") return "note";
  return "file";
}

/** An item's kind as an icon: only plain text and Markdown share the plain page icon (#4226). */
export function AllKindIcon({ kind, ...props }: IconProps & { kind: AllKind }) {
  if (kind === "note") return <ArtifactKindIcon kind="note" {...props} />;
  if (kind === "meeting" || kind === "transcript") {
    return <MicLineIcon data-kind={kind} {...props} />;
  }
  if (kind === "page") return <ArtifactKindIcon kind="canvas" {...props} />;
  if (kind === "web" || kind === "html") return <GlobeLineIcon data-kind={kind} {...props} />;
  if (kind === "image") return <ImageLineIcon data-kind="image" {...props} />;
  if (kind === "pptx" || kind === "xlsx" || kind === "docx" || kind === "pdf") {
    return <ArtifactKindIcon kind="file" fileKind={kind} {...props} />;
  }
  if (kind === "csv") {
    return <ArtifactKindIcon kind="file" fileKind="xlsx" data-kind="csv" {...props} />;
  }
  if (kind === "rtf") {
    return <ArtifactKindIcon kind="file" fileKind="docx" data-kind="rtf" {...props} />;
  }
  return <DocumentLineIcon kind={kind} {...props} />;
}

/** One small coloured mark per kind in All: a line icon on a pale rounded tile of the same hue. */
export function AllKindMark({ kind, size }: { kind: AllKind; size: "card" | "row" }) {
  const tone = kindMarkTone(kind);
  const box =
    size === "card"
      ? "all-kind-tile--card size-[22px] rounded-[6px]"
      : "all-kind-tile--row size-[26px] rounded-[7px]";
  return (
    <span
      aria-hidden="true"
      data-testid="all-kind-mark"
      data-kind-tone={tone}
      className={`grid shrink-0 place-items-center ${box} ${KIND_MARK_CLASS[tone]}`}
    >
      <AllKindIcon kind={kind} aria-hidden="true" />
    </span>
  );
}

export function useItemDocument(item: AllItem): Document | undefined {
  return useAppStore((state) =>
    item.ref.kind === "document"
      ? state.documents.find((each) => each.id === item.ref.id)
      : undefined,
  );
}

export function documentHasStatus(document: Document | undefined): boolean {
  if (!document) return false;
  return fileStatusLabel(document.fileStatus) !== null || document.status !== "ready";
}

/** Quiet descriptors of a Document ("Not cited", "Your note"): shown with name/meta, never in Check. */
export function DocumentQuietLabels({ item }: { item: AllItem }) {
  const document = useItemDocument(item);
  if (!document) return null;
  return (
    <>
      <NotCitedLabel item={document} />
      <YourNoteLabel item={document} />
    </>
  );
}

/** A Document's reading or file state ("Queued", "Failed", "File missing"); nothing once ready. */
export function DocumentState({ item }: { item: AllItem }) {
  const document = useItemDocument(item);
  if (!document) return null;
  return <DocumentStatusLabel item={document} />;
}

export function useIsRecording(item: AllItem): boolean {
  return useMeetings(
    (state) =>
      item.kind === "meeting" &&
      state.meetings.some(
        (meeting) => meeting.mindId === item.ref.id && meeting.status === "recording",
      ),
  );
}

/** A meeting that records now, as its Note's row showed it, in any window. */
export function RecordingDot({ item }: { item: AllItem }) {
  const t = useT();
  const recording = useIsRecording(item);
  if (!recording) return null;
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
