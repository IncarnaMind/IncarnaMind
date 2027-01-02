import type { AllKind } from "../../allItems";
import {
  ArtifactKindIcon,
  DocumentLineIcon,
  GlobeLineIcon,
  type IconProps,
  ImageLineIcon,
  MicLineIcon,
} from "../icons";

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
