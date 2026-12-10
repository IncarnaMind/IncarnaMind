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

export interface InlineRef {
  offset: number;
  signature: string;
}

export interface CitationInfo {
  offset: number;
  id: string | null;
  documentId: string | null;
  contentHash: string | null;
}

export interface BlockRead {
  prose: string;
  inlines: InlineRef[];
  citations: CitationInfo[];
  hasRequestProposal: boolean;
}

interface DeltaRun {
  insert?: unknown;
  attributes?: Record<string, unknown>;
}

const INERT_BEFORE_NUMBERS = /\[\u2060(?=\\*[\^=]?\\*\d)/g;
const HAS_PIPE = /[|｜]/;
const TABLE_NODES = new Set(["table", "tableCell", "tableHeader"]);

// Core's proposal echo inserts U+2060 after "[" before digits (inertBeforeNumbers, proposals.ts)
// and after every "[" on lines holding a table pipe ("|" or "｜", inertBrackets) or inside a
// table cell. Strip only those bracket joiners so an AI cannot slip an invisible joiner after "["
// on a plain non-pipe line (#4292).
export function stripBracketJoiners(text: string, inTable = false): string {
  if (!text.includes("[\u2060")) return text;
  if (inTable) return text.replaceAll("[\u2060", "[");
  return text
    .split("\n")
    .map((line) =>
      HAS_PIPE.test(line)
        ? line.replaceAll("[\u2060", "[")
        : line.replace(INERT_BEFORE_NUMBERS, "["),
    )
    .join("\n");
}

/** Normalizes target fragments with the full line's pipe context so a pipe in `after` covers `[` in `before`/`sentence` (#4292). */
export function normalizeTargetFragments(
  target: { before: string; sentence: string; after: string },
  inTable: boolean,
): { before: string; sentence: string; after: string } {
  const beforeNl = target.before.lastIndexOf("\n");
  const beforeTail = beforeNl === -1 ? target.before : target.before.slice(beforeNl + 1);
  const afterNl = target.after.indexOf("\n");
  const afterHead = afterNl === -1 ? target.after : target.after.slice(0, afterNl);
  const lineHasPipe = inTable || HAS_PIPE.test(`${beforeTail}${target.sentence}${afterHead}`);
  return {
    before:
      beforeNl === -1
        ? stripBracketJoiners(target.before, lineHasPipe)
        : stripBracketJoiners(target.before.slice(0, beforeNl + 1), inTable) +
          stripBracketJoiners(beforeTail, lineHasPipe),
    sentence: stripBracketJoiners(target.sentence, lineHasPipe),
    after:
      afterNl === -1
        ? stripBracketJoiners(target.after, lineHasPipe)
        : stripBracketJoiners(afterHead, lineHasPipe) +
          stripBracketJoiners(target.after.slice(afterNl), inTable),
  };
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

function inlineSignature(element: Y.XmlElement, inTable: boolean): string {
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
    stripBracketJoiners(targetText(element), inTable),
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
  inTable = false,
): BlockRead {
  type Event = { kind: "text"; text: string } | { kind: "inline"; element: Y.XmlElement };
  const events: Event[] = [];
  let rawProse = "";
  let hasRequestProposal = false;

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      let piece = "";
      for (const run of child.toDelta() as DeltaRun[]) {
        const { added, removed } = runProposal(run, request);
        if (added || removed) hasRequestProposal = true;
        if ((side === "before" && added) || (side === "after" && removed)) continue;
        if (typeof run.insert === "string") piece += run.insert;
      }
      if (piece !== "") {
        events.push({ kind: "text", text: piece });
        rawProse += piece;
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
      events.push({ kind: "text", text: "\n" });
      rawProse += "\n";
      continue;
    }
    events.push({ kind: "inline", element: child });
  }

  const pipeLines = rawProse.split("\n").map((line) => inTable || HAS_PIPE.test(line));
  let prose = "";
  let lineIndex = 0;
  const inlines: InlineRef[] = [];
  const citations: CitationInfo[] = [];

  for (const event of events) {
    if (event.kind === "text") {
      const parts = event.text.split("\n");
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) {
          prose += "\n";
          lineIndex += 1;
        }
        const seg = parts[i] ?? "";
        if (seg !== "") {
          prose += pipeLines[lineIndex]
            ? seg.replaceAll("[\u2060", "[")
            : seg.replace(INERT_BEFORE_NUMBERS, "[");
        }
      }
      continue;
    }
    const child = event.element;
    if (child.nodeName === CITATION_NODE) {
      citations.push({
        offset: prose.length,
        id: stringAttr(child, "id"),
        documentId: stringAttr(child, "documentId"),
        contentHash: stringAttr(child, "contentHash"),
      });
    }
    inlines.push({ offset: prose.length, signature: inlineSignature(child, inTable) });
  }
  return { prose, inlines, citations, hasRequestProposal };
}

export function findBlockById(
  parent: Y.XmlFragment | Y.XmlElement,
  blockId: string,
  inTable = false,
): {
  element: Y.XmlElement;
  parent: Y.XmlFragment | Y.XmlElement;
  index: number;
  inTable: boolean;
} | null {
  const children = parent.toArray();
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (!(child instanceof Y.XmlElement)) continue;
    const childInTable = inTable || TABLE_NODES.has(child.nodeName);
    if (child.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId) {
      return { element: child, parent, index, inTable: childInTable };
    }
    const nested = findBlockById(child, blockId, childInTable);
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
