import { randomUUID } from "node:crypto";
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { everySentence } from "../../src/core/answers/checks/sentences";
import type { Document, MindContentSnapshot, NoteSelectionBlock } from "../../src/core/api";
import { CITATION_NODE, MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { readNoteState } from "../../src/renderer/src/noteState";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { setMindScope } from "../../src/shared/mindScope";
import { decideProposals, NODE_CHARACTER, pendingProposals } from "../../src/shared/proposals";
import { NO_SCOPE } from "../../src/shared/searchScope";
import type { CheckCounts } from "./table";

const mindSchema = getSchema(noteExtensions());

export interface InspectedNoteCitation {
  documentId: string;
  documentName: string;
}

export interface InspectedNote {
  text: string;
  hasSummary: boolean;
  checkCounts: CheckCounts;
  noteCitations: InspectedNoteCitation[];
}

/**
 * Checks whether the Note received a substantive 3-point summary of the Northwind Documents:
 * at least 3 non-empty content lines/items (or numbered/bulleted points) containing Northwind figures.
 */
function detectsSummaryPoints(text: string, minPoints = 3): boolean {
  const lines = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const figureHits = [/48\.2|4820/, /18\.4/, /1,?420|19\.6|1960|96\.7|22%/].filter((pattern) =>
    pattern.test(text),
  ).length;
  const numberedOrBulleted = lines.filter((line) => /^(?:\d+[.)、]|[-*•])\s*/.test(line)).length;
  return figureHits >= 2 && (lines.length >= minPoints || numberedOrBulleted >= minPoints);
}

export function inspectNoteSnapshot(
  snapshot: MindContentSnapshot,
  documents: readonly Document[],
  folderId: string | null,
  minSummaryPoints = 3,
): InspectedNote {
  const doc = new Y.Doc();
  try {
    const state =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, state);
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const root = yXmlFragmentToProseMirrorRootNode(fragment, mindSchema);
    const text = root.textBetween(0, root.content.size, "\n").trim();
    const { health } = readNoteState({
      doc,
      cellFigures: snapshot.cellFigures ?? [],
      footing: snapshot.footing ?? [],
      judged: snapshot.judged ?? undefined,
      documents,
      keptCitationTexts: [],
      folderId,
    });
    const mindCheck = mindCheckOf(doc);
    const checkCounts: CheckCounts = {
      supported: health.supported,
      contradicted: health.contradicted.length,
      unsupported: health.unsupported.length,
      notFound: health.notFound.length,
      needLook: health.lookClaims.length,
      notChecked: health.toCheck.length,
      unreported: mindCheck?.unchecked?.length ?? 0,
      total: health.checkable,
    };
    const nameById = new Map(documents.map((d) => [d.id, d.name]));
    const noteCitations: InspectedNoteCitation[] = [];
    root.descendants((node) => {
      if (node.type.name === CITATION_NODE) {
        const documentId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
        if (documentId) {
          noteCitations.push({
            documentId,
            documentName:
              nameById.get(documentId) ??
              (typeof node.attrs.documentName === "string" ? node.attrs.documentName : documentId),
          });
        }
      }
    });
    return {
      text,
      hasSummary: detectsSummaryPoints(text, minSummaryPoints),
      checkCounts,
      noteCitations,
    };
  } finally {
    doc.destroy();
  }
}

/** Builds a Yjs update that clears a Note's chosen Search scope (`NO_SCOPE`), as the Note foot's × does (#4275). */
export function buildClearMindScopeUpdate(baseSnapshot?: MindContentSnapshot | null): Uint8Array {
  const doc = new Y.Doc();
  try {
    if (baseSnapshot) {
      const state =
        baseSnapshot.state instanceof Uint8Array
          ? baseSnapshot.state
          : Uint8Array.from(baseSnapshot.state);
      Y.applyUpdate(doc, state);
    }
    const before = Y.encodeStateVector(doc);
    setMindScope(doc, NO_SCOPE);
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

/**
 * Builds a Yjs update that seeds a Note with paragraphs stored the same way the editor stores a
 * person's typed text (ProseMirror schema via `updateYFragment`, each paragraph carrying a UUID
 * block `id` so `read_mind` and `check_mind_yourself` see every sentence).
 */
export function buildSeedNoteUpdate(
  text: string,
  baseSnapshot?: MindContentSnapshot | null,
): Uint8Array {
  const doc = new Y.Doc();
  try {
    if (baseSnapshot) {
      const state =
        baseSnapshot.state instanceof Uint8Array
          ? baseSnapshot.state
          : Uint8Array.from(baseSnapshot.state);
      Y.applyUpdate(doc, state);
    }
    const before = Y.encodeStateVector(doc);
    const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    const pmDoc = mindSchema.nodeFromJSON({
      type: "doc",
      content: lines.map((line) => ({
        type: "paragraph",
        attrs: { id: randomUUID() },
        content: [{ type: "text", text: line }],
      })),
    });
    doc.transact(() => {
      updateYFragment(doc, fragment, pmDoc, { mapping: new Map(), isOMark: new Map() });
    });
    return baseSnapshot ? Y.encodeStateAsUpdate(doc, before) : Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/** Counts checkable sentences the core's reader sees in a Note snapshot. */
export function countReadableSentences(snapshot: MindContentSnapshot): number {
  const doc = new Y.Doc();
  try {
    const state =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, state);
    return everySentence(doc.getXmlFragment(MIND_CONTENT_FIELD)).length;
  } finally {
    doc.destroy();
  }
}

/**
 * Accepts matching proposals on the Note's Yjs document (defaulting to all proposals for existing
 * writer shapes, or filtered to `applied` request ids for custom requests so waiting Proposals stay
 * pending as the app keeps them).
 */
export function buildAcceptProposalsUpdate(
  snapshot: Pick<MindContentSnapshot, "state">,
  match: Parameters<typeof decideProposals>[1] = () => true,
): Uint8Array | null {
  const doc = new Y.Doc();
  try {
    const state =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, state);
    const before = Y.encodeStateVector(doc);
    let resolved = 0;
    doc.transact(() => {
      resolved = decideProposals(doc.getXmlFragment(MIND_CONTENT_FIELD), match, "accept").length;
    });
    if (resolved === 0) return null;
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

/** Counts Proposals still waiting in the Note's Yjs document. */
export function countPendingProposals(snapshot: Pick<MindContentSnapshot, "state">): number {
  const doc = new Y.Doc();
  try {
    const state =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, state);
    return pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).length;
  } finally {
    doc.destroy();
  }
}

const selectionLeafOf = (node: ProseMirrorNode) =>
  node.type.name === "hardBreak" ? " " : NODE_CHARACTER;

/**
 * Builds the exact `{ quote, selection }` payload the renderer's `selectedForRequest` passes to
 * `core.askInNote` for the unique occurrence of `selectionText` in the seeded Note snapshot.
 */
export function buildSelectionFromSnapshot(
  snapshot: Pick<MindContentSnapshot, "state">,
  selectionText: string,
): { quote: string; selection: NoteSelectionBlock[] } {
  const doc = new Y.Doc();
  try {
    const state =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, state);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const blocks: { start: number; end: number; text: string }[] = [];
    root.forEach((node, offset) => {
      const start = offset + 1;
      const end = offset + node.nodeSize - 1;
      blocks.push({ start, end, text: root.textBetween(start, end, " ", selectionLeafOf) });
    });
    const joined = blocks.map((b) => b.text).join("\n");
    const needle = selectionText.replace(/\r?\n+/g, "\n");
    const first = joined.indexOf(needle);
    if (first === -1 || joined.indexOf(needle, first + 1) !== -1) {
      throw new Error(
        `Selection "${selectionText}" did not match uniquely in the seeded Note snapshot.`,
      );
    }
    const charToPos = (charIndex: number): number => {
      let cursor = 0;
      for (let i = 0; i < blocks.length; i += 1) {
        const block = blocks[i];
        if (!block) continue;
        const nextCursor = cursor + block.text.length;
        if (charIndex <= nextCursor) {
          return block.start + (charIndex - cursor);
        }
        cursor = nextCursor + 1;
      }
      const last = blocks.at(-1);
      return last ? last.end : 1;
    };
    const from = charToPos(first);
    const to = charToPos(first + needle.length);
    const selection: NoteSelectionBlock[] = [];
    root.forEach((node, offset) => {
      const start = offset + 1;
      const end = offset + node.nodeSize - 1;
      if (end <= from || start >= to) return;
      const blockId = node.attrs.id;
      if (typeof blockId !== "string" || blockId === "") return;
      selection.push({
        blockId,
        before: root.textBetween(start, Math.max(start, from), " ", selectionLeafOf),
        after: root.textBetween(Math.min(end, to), end, " ", selectionLeafOf),
      });
    });
    const quote = root.textBetween(from, to, " ", "").trim();
    if (!quote || selection.length === 0) {
      throw new Error(`Selection "${selectionText}" resolved to no Note blocks.`);
    }
    return { quote, selection };
  } finally {
    doc.destroy();
  }
}
