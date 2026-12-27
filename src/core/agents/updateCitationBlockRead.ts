import * as Y from "yjs";
import { markValueOf } from "../../shared/markKeys";
import { readProposalAttribute, readProposalRef, targetText } from "../../shared/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../api";
import { type AgentWallContext, inlineNodeShown } from "./namedReadRich";

export interface InlineRef {
  offset: number;
  signature: string;
}

export interface CitationInfo {
  offset: number;
  id: string | null;
  documentId: string | null;
  contentHash: string | null;
  node: Y.XmlElement;
}

export interface BlockRead {
  prose: string;
  /** Prose with chips and inline/floating pictures expanded via `inlineNodeShown` (#4936). */
  shown: string;
  /** For each character index in `shown` (plus trailing end), the matching offset in `prose`. */
  proseOffsets: number[];
  inlines: InlineRef[];
  citations: CitationInfo[];
  hasRequestProposal: boolean;
}

interface DeltaRun {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

// Core's proposal echo inserts U+2060 after "[" before digits (inertBeforeNumbers, proposals.ts)
// and after every "[" on lines holding a table pipe ("|" or "｜", inertBrackets); strip that
// bracket joiner in prefix/suffix and inline comparisons while keeping mid-word joiners checked.
export function stripBracketJoiners(text: string): string {
  return text.replaceAll("[\u2060", "[");
}

function stringAttr(element: Y.XmlElement, key: string): string | null {
  const value: unknown = element.getAttribute(key);
  return typeof value === "string" && value !== "" ? value : null;
}

export function normalizeWords(text: string): string {
  return text
    .replaceAll("\u2060", "")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?。，；：！？])/gu, "$1")
    .trim();
}

function inlineSignature(element: Y.XmlElement): string {
  if (element.nodeName === CITATION_NODE) {
    return JSON.stringify([
      "citation",
      stringAttr(element, "documentId"),
      stringAttr(element, "contentHash"),
      stringAttr(element, "quote"),
      element.getAttribute("pageFrom") ?? null,
      element.getAttribute("pageTo") ?? null,
    ]);
  }
  return JSON.stringify([
    element.nodeName,
    stringAttr(element, BLOCK_ID_ATTRIBUTE) ?? stringAttr(element, "id"),
    stripBracketJoiners(targetText(element)),
  ]);
}

function runProposal(run: DeltaRun, request: string): { added: boolean; removed: boolean } {
  return {
    added: readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes))?.request === request,
    removed:
      readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes))?.request === request,
  };
}

export function readBlock(
  element: Y.XmlElement,
  request: string,
  side: "before" | "after",
  wallWriting?: AgentWallContext | null,
): BlockRead {
  let prose = "";
  let shown = "";
  const proseOffsets: number[] = [];
  let chunk = "";
  const flush = () => {
    if (chunk !== "") {
      const cleaned = stripBracketJoiners(chunk);
      const base = prose.length;
      prose += cleaned;
      shown += cleaned;
      for (let i = 0; i < cleaned.length; i++) proseOffsets.push(base + i);
      chunk = "";
    }
  };
  const inlines: InlineRef[] = [];
  const citations: CitationInfo[] = [];
  let hasRequestProposal = false;

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as DeltaRun[]) {
        const { added, removed } = runProposal(run, request);
        if (added || removed) hasRequestProposal = true;
        if ((side === "before" && added) || (side === "after" && removed)) continue;
        if (typeof run.insert === "string") chunk += run.insert;
      }
      continue;
    }
    if (!(child instanceof Y.XmlElement)) continue;
    const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
    if (attr?.request === request) hasRequestProposal = true;
    if (
      attr?.request === request &&
      ((side === "before" && attr.kind === "insert") ||
        (side === "after" && attr.kind === "delete"))
    ) {
      continue;
    }
    if (child.nodeName === "hardBreak") {
      chunk += "\n";
      continue;
    }
    flush();
    if (child.nodeName === CITATION_NODE) {
      citations.push({
        offset: prose.length,
        id: stringAttr(child, "id"),
        documentId: stringAttr(child, "documentId"),
        contentHash: stringAttr(child, "contentHash"),
        node: child,
      });
    } else {
      const extra = inlineNodeShown(child, { wallWriting, raw: true });
      if (extra) {
        shown += extra.text;
        for (let i = 0; i < extra.text.length; i++) proseOffsets.push(prose.length);
      }
    }
    inlines.push({ offset: prose.length, signature: inlineSignature(child) });
  }
  flush();
  proseOffsets.push(prose.length);
  return { prose, shown, proseOffsets, inlines, citations, hasRequestProposal };
}

export function findBlockById(
  parent: Y.XmlFragment | Y.XmlElement,
  blockId: string,
): { element: Y.XmlElement; parent: Y.XmlFragment | Y.XmlElement; index: number } | null {
  const children = parent.toArray();
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId) {
      return { element: child, parent, index };
    }
    const nested = findBlockById(child, blockId);
    if (nested) return nested;
  }
  return null;
}

export function hasOtherRequestProposal(
  parent: Y.XmlFragment | Y.XmlElement,
  request: string,
  allowed: ReadonlySet<Y.XmlElement>,
): boolean {
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText) {
      const hit = (child.toDelta() as DeltaRun[]).some((run) => {
        const ref = runProposal(run, request);
        return ref.added || ref.removed;
      });
      if (hit) return true;
      continue;
    }
    if (!(child instanceof Y.XmlElement) || allowed.has(child)) continue;
    if (readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE))?.request === request) {
      return true;
    }
    if (hasOtherRequestProposal(child, request, allowed)) return true;
  }
  return false;
}
