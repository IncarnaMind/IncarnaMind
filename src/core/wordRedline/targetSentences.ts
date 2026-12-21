import * as Y from "yjs";
import { markValueOf } from "../../shared/markKeys";
import { proposalRequestOf, readProposalAttribute, readProposalRef } from "../../shared/proposals";
import { sentenceSpans } from "../../shared/sentences";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../api";
import { isRecord } from "../errors";

interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

export interface TargetSentence {
  claim: string;
  context: string;
  changeIds: string[];
}

function walkTextBlocks(container: Y.XmlFragment | Y.XmlElement, out: Y.XmlElement[]): void {
  for (const child of container.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "paragraph" || child.nodeName === "heading") out.push(child);
    else walkTextBlocks(child, out);
  }
}

function ancestorProposal(element: Y.XmlElement): { id: string; kind: "insert" | "delete" } | null {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const prop = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (prop?.id.startsWith(WORD_CHANGE_ID)) return { id: prop.id, kind: prop.kind };
  }
  return null;
}

function acceptedViewOf(element: Y.XmlElement): {
  text: string;
  insertedSpans: { changeId: string; from: number; to: number }[];
} {
  const blockProp = ancestorProposal(element);
  if (blockProp?.kind === "delete") return { text: "", insertedSpans: [] };
  let text = "";
  const insertedSpans: { changeId: string; from: number; to: number }[] = [];
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) {
      if (child.nodeName === "hardBreak") {
        const prop = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
        if (prop?.kind === "delete") continue;
        text += "\n";
      }
      continue;
    }
    if (!(child instanceof Y.XmlText)) continue;
    for (const run of child.toDelta() as Run[]) {
      if (typeof run.insert !== "string" || run.insert.length === 0) continue;
      if (readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes)) !== null) continue;
      const insRef = readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes));
      const from = text.length;
      text += run.insert;
      const to = text.length;
      if (insRef?.id.startsWith(WORD_CHANGE_ID)) {
        insertedSpans.push({ changeId: insRef.id, from, to });
      }
    }
  }
  if (blockProp?.kind === "insert" && text.trim() !== "") {
    insertedSpans.push({ changeId: blockProp.id, from: 0, to: text.length });
  }
  return { text, insertedSpans };
}

interface AcceptedDecidedRecord {
  id: string;
  blockId: string;
  offset: number;
}

function acceptedChangesIn(doc: Y.Doc | null): AcceptedDecidedRecord[] {
  if (!doc) return [];
  const out: AcceptedDecidedRecord[] = [];
  doc.getMap<unknown>(MIND_PROPOSAL_REQUESTS_FIELD).forEach((value, id) => {
    if (!id.startsWith(WORD_CHANGE_ID) || !isRecord(value)) return;
    const made = proposalRequestOf(doc, id);
    const decided = value.decided;
    if (made?.source !== "word-change" || !isRecord(decided)) return;
    if (decided.outcome !== "accept" || typeof decided.blockId !== "string") return;
    const excerpt = Array.isArray(decided.excerpt) ? decided.excerpt : [];
    const hasInsert = excerpt.some(
      (part) =>
        isRecord(part) &&
        part.kind === "insert" &&
        typeof part.text === "string" &&
        part.text.trim() !== "",
    );
    if (!hasInsert) return;
    out.push({
      id,
      blockId: decided.blockId,
      offset: typeof decided.offset === "number" ? decided.offset : 0,
    });
  });
  return out;
}

/**
 * Extracts every sentence containing a non-rejected inserted or modified change, deduplicated by
 * sentence text so checking 10 changes runs each distinct sentence once in one batched Check.
 */
export function redlineTargetSentences(blocks: Y.XmlFragment): TargetSentence[] {
  const elements: Y.XmlElement[] = [];
  walkTextBlocks(blocks, elements);
  const byClaim = new Map<string, TargetSentence>();
  const add = (claim: string, context: string, changeId: string) => {
    const trimmed = claim.trim();
    if (trimmed === "") return;
    const existing = byClaim.get(trimmed);
    if (existing) {
      if (!existing.changeIds.includes(changeId)) existing.changeIds.push(changeId);
    } else {
      byClaim.set(trimmed, { claim: trimmed, context, changeIds: [changeId] });
    }
  };

  const acceptedByBlock = new Map<string, AcceptedDecidedRecord[]>();
  for (const item of acceptedChangesIn(blocks.doc)) {
    const list = acceptedByBlock.get(item.blockId) ?? [];
    list.push(item);
    acceptedByBlock.set(item.blockId, list);
  }

  for (const element of elements) {
    const { text, insertedSpans } = acceptedViewOf(element);
    if (text.trim() === "") continue;
    const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    const acceptedHere = typeof blockId === "string" ? (acceptedByBlock.get(blockId) ?? []) : [];
    if (insertedSpans.length === 0 && acceptedHere.length === 0) continue;

    const spans = sentenceSpans(text);
    const sentences = spans.length > 0 ? spans : [{ from: 0, to: text.length }];

    for (const ins of insertedSpans) {
      let matched = false;
      for (const span of sentences) {
        if (span.from < ins.to && span.to > ins.from) {
          add(text.slice(span.from, span.to), text, ins.changeId);
          matched = true;
        }
      }
      if (!matched) add(text, text, ins.changeId);
    }
    for (const acc of acceptedHere) {
      const span =
        sentences.find((each) => each.from <= acc.offset && acc.offset <= each.to) ?? sentences[0];
      if (span) add(text.slice(span.from, span.to), text, acc.id);
    }
  }
  return [...byClaim.values()];
}
