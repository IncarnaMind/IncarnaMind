import type { VirtualElement } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { CitationForm } from "../../../shared/citationStyles";
import type { CitationLive } from "../../../shared/citations";
import type { CitePlace } from "./citeRequest";
import type { ClaimContext } from "./claimChecks";
import type { FootnoteLabel } from "./FootnoteView";
import type { MathVisit } from "./mathVisit";
import type { MyNotesStep } from "./myNotes";

export interface DragHandleHost {
  getReferencedVirtualElement: () => VirtualElement | null;
  onNodeChange: (data: { editor: Editor; node: ProseMirrorNode | null; pos: number }) => void;
}

/**
 * Mutable bridge between a kept Tiptap `Editor` and whichever mounted `MindEditorView` /
 * `BlockHandle` currently shows it (#3188).
 */
export interface MindEditorHost {
  placeholder: { body: string; title: string };
  footnoteLabel: FootnoteLabel;
  form: CitationForm;
  live: CitationLive;
  initialClaimContext: ClaimContext;
  tellMyNotes: (said: MyNotesStep) => void;
  onEditMath: (pos: number, visit?: MathVisit) => void;
  onCite: (place: CitePlace) => void;
  dragHandleElement: HTMLElement | null;
  dragHandle: DragHandleHost | null;
  appliedLabel: string;
  appliedEmptyFormula: string;
  appliedForm: CitationForm;
  appliedLive: CitationLive;
}
