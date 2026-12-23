import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CLAIM_CHECK_MARK,
  MIND_SETTINGS_FIELD,
} from "../../../core/api";
import { sentenceIn } from "../../../shared/inlineText";
import { omittedOpinions, readOpinionSentences } from "../../../shared/opinions";
import { verificationOf, type WorkbookCheck } from "../../../shared/verification";
import { claimPlaces, claimSpans } from "./claimChecks";

type BlockSentence = {
  text: string;
  occurrence: number;
  from: number;
  to: number;
  starts: (number | null)[];
  ends: (number | null)[];
};

/** Each Block's sentences, at its start 0: a Block that didn't change keeps them across edits. */
const blockSentences = new WeakMap<ProseMirrorNode, BlockSentence[]>();

function sentencesOf(block: ProseMirrorNode): BlockSentence[] {
  const known = blockSentences.get(block);
  if (known) return known;
  const places = claimPlaces(block, 0);
  const occurrences = new Map<string, number>();
  const found = places.sentences.map((span) => {
    const read = sentenceIn(places, span.start, span.end);
    const occurrence = occurrences.get(span.text) ?? 0;
    occurrences.set(span.text, occurrence + 1);
    return {
      text: span.text,
      occurrence,
      from: span.from,
      to: span.to,
      starts: read?.starts ?? [],
      ends: read?.ends ?? [],
    };
  });
  blockSentences.set(block, found);
  return found;
}

const shifted = (places: readonly (number | null)[], by: number) =>
  places.map((place) => (place === null ? null : place + by));

/** The sentences of the Blocks named, where they are in the document now. */
export function opinionLocations(doc: ProseMirrorNode, blockIds: ReadonlySet<string>) {
  const sentences: (BlockSentence & { blockId: string })[] = [];
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    const blockId: unknown = block.attrs[BLOCK_ID_ATTRIBUTE];
    if (typeof blockId !== "string" || !blockIds.has(blockId)) return false;
    for (const each of sentencesOf(block)) {
      sentences.push({
        ...each,
        blockId,
        from: each.from + pos,
        to: each.to + pos,
        starts: shifted(each.starts, pos),
        ends: shifted(each.ends, pos),
      });
    }
    return false;
  });
  return sentences;
}

const NO_OPINION_BLOCKS: readonly string[] = [];
const nodeOpinionBlocks = new WeakMap<ProseMirrorNode, readonly string[]>();

function hasUnjudgedOpinionPart(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const parts = (value as { parts?: unknown }).parts;
  return (
    Array.isArray(parts) &&
    parts.some(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        (part as { kind?: unknown }).kind === "opinion" &&
        (part as { verdict?: unknown }).verdict === null,
    )
  );
}

/** Block ids under `node` whose check marks carry an unjudged opinion part, cached per node (#3943). */
function opinionBlockIdsIn(node: ProseMirrorNode): readonly string[] {
  const known = nodeOpinionBlocks.get(node);
  if (known) return known;
  if (node.isTextblock) {
    const blockId = node.attrs[BLOCK_ID_ATTRIBUTE];
    let has = false;
    if (typeof blockId === "string") {
      node.forEach((child) => {
        if (has) return;
        for (const mark of child.marks) {
          if (mark.type.name === CLAIM_CHECK_MARK && hasUnjudgedOpinionPart(mark.attrs)) {
            has = true;
            return;
          }
        }
        if (
          child.type.name === CALCULATED_FIGURE_NODE &&
          hasUnjudgedOpinionPart(child.attrs[CLAIM_CHECK_MARK])
        ) {
          has = true;
        }
      });
    }
    const result = has && typeof blockId === "string" ? [blockId] : NO_OPINION_BLOCKS;
    nodeOpinionBlocks.set(node, result);
    return result;
  }
  if (node.isLeaf) {
    nodeOpinionBlocks.set(node, NO_OPINION_BLOCKS);
    return NO_OPINION_BLOCKS;
  }
  let found: string[] | null = null;
  node.forEach((child) => {
    const childIds = opinionBlockIdsIn(child);
    if (childIds.length > 0) {
      if (!found) found = [];
      found.push(...childIds);
    }
  });
  const result = found ?? NO_OPINION_BLOCKS;
  nodeOpinionBlocks.set(node, result);
  return result;
}

const NO_OPINIONS: ReturnType<typeof readOpinions> = [];

/**
 * The opinions left out, by the page they were read from and the workbook record its marks are
 * read with, which is written without changing the page: each edit reads the page once, whoever asks.
 */
const computed = new WeakMap<
  ProseMirrorNode,
  { stored: string; workbook: WorkbookCheck | null; opinions: ReturnType<typeof readOpinions> }
>();

export function opinionsIn(note: ProseMirrorNode, doc: Y.Doc) {
  const rawStored = doc.getMap(MIND_SETTINGS_FIELD).get("opinionSentences");
  const markBlocks = opinionBlockIdsIn(note);
  if (
    (rawStored === undefined || (Array.isArray(rawStored) && rawStored.length === 0)) &&
    markBlocks.length === 0
  )
    return NO_OPINIONS;
  const stored = JSON.stringify(readOpinionSentences(doc));
  const workbook = verificationOf(doc)?.workbook ?? null;
  const known = computed.get(note);
  if (known?.stored === stored && known.workbook === workbook) return known.opinions;
  const opinions = readOpinions(note, doc, markBlocks, workbook);
  computed.set(note, { stored, workbook, opinions });
  return opinions;
}

function readOpinions(
  note: ProseMirrorNode,
  doc: Y.Doc,
  markBlocks: readonly string[],
  workbook: WorkbookCheck | null,
) {
  const stored = readOpinionSentences(doc);
  // Only the Blocks an opinion can be in are placed: every key would place the whole Note again.
  // A check's opinion is one of its parts it left out, with no verdict (`omittedOpinions`).
  const blockIds = new Set([...stored.map((sentence) => sentence.blockId), ...markBlocks]);
  if (blockIds.size === 0) return [];
  const claims = claimSpans(note, workbook);
  const current = opinionLocations(note, blockIds);
  const marks = claims.flatMap((claim) => {
    const sentence = current.find((each) => each.from === claim.sentence.from);
    return sentence
      ? [
          {
            ...sentence,
            id: claim.check.id,
            text: claim.check.text,
            parts: claim.check.parts,
          },
        ]
      : [];
  });
  return omittedOpinions(current, marks, stored).flatMap((opinion) => {
    const from = opinion.starts[opinion.span.start];
    const to = opinion.ends[opinion.span.end - 1];
    return typeof from !== "number" || typeof to !== "number"
      ? []
      : [{ ...opinion, range: { from, to } }];
  });
}

export function opinionSentenceRanges(note: ProseMirrorNode, doc: Y.Doc) {
  const rawStored = doc.getMap(MIND_SETTINGS_FIELD).get("opinionSentences");
  if (!Array.isArray(rawStored) || rawStored.length === 0) return [];
  const opinions = opinionsIn(note, doc);
  if (opinions.length === 0) return [];
  const marked = new Set(
    claimSpans(note, verificationOf(doc)?.workbook ?? null).map((claim) => claim.check.id),
  );
  return opinions
    .filter((opinion) => !marked.has(opinion.id))
    .map((opinion) => ({
      from: opinion.from,
      to: opinion.to,
      text: opinion.text,
    }));
}
