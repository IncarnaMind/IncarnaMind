import type { AllItem, AllKind } from "../../allItems";
import { useAppStore } from "../../store";
import { DocumentStatusLabel } from "../DocumentLabels";
import { ArtifactKindIcon, DocumentLineIcon, type IconProps, MicLineIcon } from "../icons";
import type { CheckWords } from "./itemWords";

const TONES: Record<CheckWords["tone"], string> = {
  checked: "bg-success-wash text-success",
  look: "bg-warning-wash text-warning",
  none: "bg-chip text-ink-secondary",
};

/** An item's Check state, as a small chip: green when checked, amber when something needs a look. */
export function CheckChip({ check }: { check: CheckWords | null }) {
  if (!check) return null;
  return (
    <span
      data-testid="all-check"
      data-tone={check.tone}
      className={`shrink-0 rounded-sm px-1.5 text-small leading-[18px] whitespace-nowrap ${TONES[check.tone]}`}
    >
      {check.text}
    </span>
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

/** A Document's state while it is read, or why it can't be ("Couldn't read", "File missing"). */
export function DocumentState({ item }: { item: AllItem }) {
  const document = useAppStore((state) =>
    item.ref.kind === "document"
      ? state.documents.find((each) => each.id === item.ref.id)
      : undefined,
  );
  return document ? <DocumentStatusLabel item={document} /> : null;
}
