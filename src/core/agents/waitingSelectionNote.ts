import * as Y from "yjs";
import { hasMarkIn } from "../../shared/markKeys";
import { pendingProposals, readProposalAttribute } from "../../shared/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  type NoteSelectionBlock,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../api";
import { NotFoundError } from "../errors";
import { isLeftOut } from "../leftOut";
import { layout } from "../proposals/write";
import { readRaised, verticalIn } from "../raisedDigits";
import type { Say } from "./askWhere";
import type { ConversationFilesPromptOptions } from "./conversationFilesPrompt";
import { withExamplesLine } from "./conversationFilesSession";

const MAX_BEFORE_CHARS = 240;

function clip(text: string, max = MAX_BEFORE_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function ancestorProposalKind(element: Y.XmlElement): "insert" | "delete" | null {
  let current: unknown = element;
  while (current instanceof Y.XmlElement) {
    const prop = readProposalAttribute(current.getAttribute(PROPOSAL_ATTRIBUTE));
    if (prop) return prop.kind;
    current = current.parent;
  }
  return null;
}

function isLeftOutAnywhere(element: Y.XmlElement): boolean {
  let current: unknown = element;
  while (current instanceof Y.XmlElement) {
    if (isLeftOut(current)) return true;
    current = current.parent;
  }
  return false;
}

/**
 * Plain prose of `element` before its waiting inline additions (excluding `PROPOSAL_INSERT_MARK`
 * and inline nodes such as Document chips or footnotes so walled items never appear here).
 */
function plainTextWithout(
  element: Y.XmlElement,
  mark: typeof PROPOSAL_INSERT_MARK | typeof PROPOSAL_DELETE_MARK,
): string {
  let text = "";
  for (const { node } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    for (const run of node.toDelta() as {
      insert: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      if (typeof run.insert === "string" && !hasMarkIn(mark, run.attributes)) {
        text += readRaised(run.insert, verticalIn(run.attributes));
      }
    }
  }
  return text.replace(/\s+/gu, " ").trim();
}

function findElementsByBlockId(blocks: Y.XmlFragment, wanted: ReadonlySet<string>): Y.XmlElement[] {
  const found: Y.XmlElement[] = [];
  const seen = new Set<string>();
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (typeof id === "string" && wanted.has(id) && !seen.has(id)) {
        seen.add(id);
        found.push(child);
      }
      visit(child);
    }
  };
  visit(blocks);
  return found;
}

interface WaitingSelectionSummary {
  readonly kind:
    | "rewritten"
    | "rewrittenPart"
    | "added"
    | "addedPart"
    | "removed"
    | "removedPart"
    | "rewrittenAndAdded";
  readonly before?: string;
  readonly now?: string;
}

function summarizeWaitingSelection(
  blocks: Y.XmlFragment,
  blockIds: readonly string[],
): WaitingSelectionSummary | null {
  const uniqueIds = new Set(blockIds.filter((id) => id !== ""));
  if (uniqueIds.size === 0) return null;
  const elements = findElementsByBlockId(blocks, uniqueIds);
  if (elements.length === 0) return null;

  const rewrittenBefores: string[] = [];
  const rewrittenNows: string[] = [];
  let rewrittenCount = 0;
  let addedCount = 0;
  let removedCount = 0;
  let ordinaryCount = 0;

  for (const element of elements) {
    if (isLeftOutAnywhere(element)) {
      ordinaryCount += 1;
      continue;
    }
    const wholeKind = ancestorProposalKind(element);
    if (wholeKind === "insert") {
      addedCount += 1;
      continue;
    }
    if (wholeKind === "delete") {
      removedCount += 1;
      continue;
    }
    if (pendingProposals(element).length === 0) {
      ordinaryCount += 1;
      continue;
    }
    const before = plainTextWithout(element, PROPOSAL_INSERT_MARK);
    if (before === "") {
      addedCount += 1;
    } else {
      rewrittenCount += 1;
      rewrittenBefores.push(before);
      rewrittenNows.push(plainTextWithout(element, PROPOSAL_DELETE_MARK));
    }
  }

  if (rewrittenCount === 0 && addedCount === 0 && removedCount === 0) return null;

  const partial =
    ordinaryCount > 0 ||
    rewrittenCount + addedCount + removedCount > 1 ||
    elements.length < uniqueIds.size;

  if (rewrittenCount > 0) {
    const before = clip(rewrittenBefores.join(" / "));
    const now = clip(rewrittenNows.join(" / "));
    if (addedCount > 0) return { kind: "rewrittenAndAdded", before, now };
    return { kind: partial ? "rewrittenPart" : "rewritten", before, now };
  }
  if (addedCount > 0) {
    return { kind: partial || removedCount > 0 ? "addedPart" : "added" };
  }
  return { kind: partial ? "removedPart" : "removed" };
}

/** One short English line for a Note conversation prompt when the selection touches waiting changes. */
export function waitingSelectionPromptLine(
  blocks: Y.XmlFragment,
  blockIds: readonly string[],
): string | null {
  const summary = summarizeWaitingSelection(blocks, blockIds);
  if (!summary) return null;
  switch (summary.kind) {
    case "rewritten":
      return `This is a suggestion the User hasn't accepted yet, and it is what they see in the note: the paragraph now reads “${summary.now}”. Reading the note still gives the words it replaces: “${summary.before}”. Answer about the words they see, not the replaced ones.`;
    case "rewrittenPart":
      return `Part of the selection is a suggestion the User hasn't accepted yet, and it is what they see in the note: that text now reads “${summary.now}”. Reading the note still gives the words it replaces: “${summary.before}”. Answer about the words they see, not the replaced ones.`;
    case "added":
      return "These words are a new paragraph still waiting for review, so they are not in the note’s text yet.";
    case "addedPart":
      return "Part of the selection is a new paragraph still waiting for review, so it is not in the note’s text yet.";
    case "removed":
      return "These words are in a paragraph proposed for removal, still waiting for review.";
    case "removedPart":
      return "Part of the selection is in a paragraph proposed for removal, still waiting for review.";
    case "rewrittenAndAdded":
      return `Part of the selection is suggestions the User hasn't accepted yet (including a new paragraph not in the note’s text yet), and they are what the User sees in the note: the rewritten text now reads “${summary.now}”. Reading the note still gives the words it replaces: “${summary.before}”. Answer about the words they see, not the replaced ones.`;
  }
}

/** Localized one-line note for `askAgent({ kind: "selection" })` handoff prompts. */
export function waitingSelectionAskLine(
  blocks: Y.XmlFragment,
  blockIds: readonly string[],
  say: Say,
): string | null {
  const summary = summarizeWaitingSelection(blocks, blockIds);
  if (!summary) return null;
  return say(
    `agents.ask.selection.waiting.${summary.kind}`,
    summary.before !== undefined
      ? { before: summary.before, ...(summary.now !== undefined && { now: summary.now }) }
      : undefined,
  );
}

type MindBlocksReader = <T>(mindId: string, look: (blocks: Y.XmlFragment) => T) => T;

export function parseSelectionBlockIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value.filter((id): id is string => typeof id === "string" && id !== "").slice(0, 100);
  return ids.length > 0 ? ids : undefined;
}

export function waitingSelectionForNote(
  mindBlocks: MindBlocksReader | undefined,
  mindId: string,
  quote: string,
  selection: readonly NoteSelectionBlock[] | null | undefined,
): { waitingSelection?: string } {
  if (quote === "" || !selection?.length || !mindBlocks) return {};
  try {
    const line = mindBlocks(mindId, (blocks) =>
      waitingSelectionPromptLine(
        blocks,
        selection.map((each) => each.blockId),
      ),
    );
    return line ? { waitingSelection: line } : {};
  } catch (error) {
    if (error instanceof NotFoundError) return {};
    throw error;
  }
}

export function withTurnPromptOptions(
  opts: ConversationFilesPromptOptions,
  readers: Parameters<typeof withExamplesLine>[1] & { mindBlocks?: MindBlocksReader },
  context: {
    pairingId: string;
    mindId: string;
    quote: string;
    selection?: readonly NoteSelectionBlock[] | null;
    hasUserName?: boolean;
    saidEarlier?: readonly string[];
    followUp?: boolean;
  },
): ConversationFilesPromptOptions {
  const base = withExamplesLine(opts, readers, context.pairingId, context.mindId);
  const waiting = waitingSelectionForNote(
    readers.mindBlocks,
    context.mindId,
    context.quote,
    context.selection,
  );
  return {
    ...base,
    ...waiting,
    ...(context.hasUserName && { hasUserName: true }),
    ...(context.saidEarlier && { saidEarlier: context.saidEarlier }),
    ...(context.followUp && { followUp: true }),
  };
}

export function waitingSelectionForAsk(
  mindBlocks: MindBlocksReader | undefined,
  mindId: string,
  blockIds: readonly string[] | undefined,
  say: Say,
): string | null {
  if (!blockIds?.length || !mindBlocks) return null;
  try {
    return mindBlocks(mindId, (blocks) => waitingSelectionAskLine(blocks, blockIds, say));
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}
