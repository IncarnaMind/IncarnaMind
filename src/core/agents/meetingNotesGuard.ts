import * as Y from "yjs";
import { INLINE_CODE_MARK } from "../../shared/aiText";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { countingMarksOf, hasMarkIn } from "../../shared/markKeys";
import { readProposalAttribute } from "../../shared/proposals";
import {
  CHART_NODE,
  COMMENT_MARK,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
} from "../api";
import type { EarlierNotes } from "../meetings/earlierNotes";
import { fillFingerprint } from "../meetings/refill";
import { layout, textBlocksOf } from "../proposals/write";
import type { CallHears } from "./askedChecks";
import { findElementById, tablePartsTaken } from "./meetingTableParts";
import { type InvalidNoteWrite, invalidNoteWrite } from "./noteWriteRefusal";
import type { NamedChange, NamedNote, NamedOptions, NamedParagraph } from "./proposals";

type Attributes = Record<string, unknown>;

// Atom whole blocks whose stored Note schema carries no authorship mark (`codeBlock` carries
// `GENERATED_MARK` on its text runs and is classified by `tallyTextBlock` instead, #4319).
const PROTECTED_WHOLE_BLOCKS: ReadonlySet<string> = new Set([
  PICTURE_NODE,
  CHART_NODE,
  "blockMath",
  "horizontalRule",
]);

const USER_INLINE_NODES: ReadonlySet<string> = new Set([
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  "inlineMath",
]);

const isInsertedProposal = (element: Y.XmlElement): boolean =>
  readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";

/** Counts non-whitespace AI and User characters plus non-AI inline nodes and comment marks in one text block. */
function tallyTextBlock(element: Y.XmlElement): {
  ai: number;
  user: number;
  hasUserInline: boolean;
} {
  let ai = 0;
  let user = 0;
  let hasUserInline = false;
  const isCode = element.nodeName === "codeBlock";
  for (const { node } of layout(element)) {
    if (node instanceof Y.XmlText) {
      for (const run of node.toDelta() as { insert: unknown; attributes?: Attributes }[]) {
        if (typeof run.insert !== "string") continue;
        const attrs = run.attributes ?? {};
        if (hasMarkIn(PROPOSAL_INSERT_MARK, attrs)) continue;
        if (countingMarksOf(COMMENT_MARK, attrs).length > 0) hasUserInline = true;
        if (attrs[GENERATED_MARK] != null) {
          ai += run.insert.replace(/\s+/g, "").length;
        } else {
          user += isCode ? run.insert.length : run.insert.replace(/\s+/g, "").length;
        }
      }
      continue;
    }
    if (node instanceof Y.XmlElement && !isInsertedProposal(node)) {
      if (USER_INLINE_NODES.has(node.nodeName) || PROTECTED_WHOLE_BLOCKS.has(node.nodeName)) {
        hasUserInline = true;
      }
    }
  }
  return { ai, user, hasUserInline };
}

function tallyTableBlocks(parent: Y.XmlElement): { ai: number; user: number; hasUser: boolean } {
  let ai = 0;
  let user = 0;
  let hasUser = false;
  for (const { element: cell } of textBlocksOf(parent)) {
    if (isInsertedProposal(cell)) continue;
    const counts = tallyTextBlock(cell);
    ai += counts.ai;
    user += counts.user;
    if (counts.hasUserInline) hasUser = true;
  }
  const visit = (node: Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement) || isInsertedProposal(child)) continue;
      if (PROTECTED_WHOLE_BLOCKS.has(child.nodeName)) {
        hasUser = true;
        continue;
      }
      if (child.nodeName === "codeBlock") {
        const counts = tallyTextBlock(child);
        ai += counts.ai;
        user += counts.user;
        if (counts.hasUserInline || (counts.ai === 0 && counts.user === 0)) hasUser = true;
        continue;
      }
      visit(child);
    }
  };
  visit(parent);
  return { ai, user, hasUser };
}

/**
 * Ownership of a Block in a meeting Note (#4270, #4319): null only when the Block is wholly
 * AI-written and unchanged by the User. Code blocks are told apart by `GENERATED_MARK` on their
 * text runs; atom blocks with no authorship mark in the stored Note (pictures, charts, display
 * formulas, horizontal rules, inline formulas) and paragraphs with User text or comment marks stay
 * protected.
 */
export function classifyMeetingBlock(element: Y.XmlElement): "wrote" | "changed" | null {
  if (PROTECTED_WHOLE_BLOCKS.has(element.nodeName)) return "wrote";
  if (element.nodeName === "table") {
    const { ai, user, hasUser } = tallyTableBlocks(element);
    if (user > 0 || hasUser) return ai > 0 ? "changed" : "wrote";
    return ai > 0 ? null : "wrote";
  }
  const { ai, user, hasUserInline } = tallyTextBlock(element);
  if (user > 0 || hasUserInline) return ai > 0 ? "changed" : "wrote";
  return ai > 0 ? null : "wrote";
}

/** The words read_mind puts before a paragraph that isn't the AI's to replace, and how it tells. */
export interface MeetingUsers {
  wrote: string;
  changed: string;
  /** Before a Block another request wrote, which writing meeting notes keeps (#4319). */
  others?: string;
  allBlocks?: true;
  /** What writing meeting notes again may replace: every other Block is kept (#4319). */
  earlier?: EarlierNotes;
}

export const labelsOf = (users: MeetingUsers | undefined) => [
  users?.wrote,
  users?.changed,
  users?.others,
];

/**
 * Whose a Block is as a request writing meeting notes reads it (#4319): with the earlier notes
 * known, a Block of theirs is the AI's to replace, and any other is the User's or another
 * request's ("others"), which it keeps.
 */
function meetingUsersOf(
  element: Y.XmlElement,
  earlier: EarlierNotes | undefined,
): NamedParagraph["users"] {
  if (!earlier) return classifyMeetingBlock(element);
  if (earlier(element)) return null;
  return classifyMeetingBlock(element) ?? "others";
}

/** `NamedParagraph["users"]` for a table, picture, code block, formula or rule on a meeting Note. */
export const wholeBlockUsers = (
  element: Y.XmlElement,
  users: MeetingUsers | undefined,
  added: boolean,
): NamedParagraph["users"] =>
  users?.allBlocks && !added ? meetingUsersOf(element, users.earlier) : null;

/** Whether any of a table's parts holds the User's writing: text, a code block or a figure. */
const holdsYours = (parts: readonly Y.XmlElement[]): boolean =>
  parts.some((part) => {
    const { user, hasUser } = tallyTableBlocks(part);
    return user > 0 || hasUser;
  });

/**
 * Paragraph names targeted for removal or replacement by a meeting-notes `propose_changes` call
 * that are not wholly AI-written and unchanged by the User (#4270).
 */
export function protectedMeetingBlocks(
  blocks: Y.XmlFragment,
  note: NamedNote,
  changes: readonly NamedChange[],
): string[] {
  const { earlier } = note;
  const seen = new Set<string>();
  const blocked: string[] = [];
  for (const change of changes) {
    if (change.kind === "add") continue;
    const paragraph = note.paragraphs[change.at];
    if (!paragraph || paragraph.yours === "added" || seen.has(paragraph.name)) continue;
    const element = findElementById(blocks, paragraph.blockId);
    if (!element) continue;
    if (earlier ? !earlier(element) : classifyMeetingBlock(element) !== null) {
      seen.add(paragraph.name);
      blocked.push(paragraph.name);
    }
  }
  return blocked;
}

/** Actionable refusal naming every protected paragraph a meeting-notes call tried to remove or replace. */
export function meetingProtectedError(
  t: (key: MessageKey, params?: MessageParams) => string,
  names: readonly string[],
): InvalidNoteWrite {
  if (names.length === 1) {
    return invalidNoteWrite(t, "keep-yours", "agents.propose.meetingKeepUser.one", {
      name: names[0] ?? "",
    });
  }
  return invalidNoteWrite(t, "keep-yours", "agents.propose.meetingKeepUser.other", {
    names: names.join(t("agents.propose.namesJoin")),
  });
}

/** Captures before-write fingerprints of Blocks targeted for in-place rewrite (#4270). */
export function rewrittenBlockFingerprints(
  meetingNotes: boolean | undefined,
  blocks: Y.XmlFragment,
  note: NamedNote,
  changes: readonly NamedChange[],
): Record<string, string> | undefined {
  if (!meetingNotes) return undefined;
  const out: Record<string, string> = {};
  for (const change of changes) {
    if (change.kind !== "rewrite") continue;
    const blockId = note.paragraphs[change.at]?.blockId;
    if (!blockId || blockId in out) continue;
    const element = findElementById(blocks, blockId);
    if (element) out[blockId] = fillFingerprint(element);
  }
  return out;
}

export function whoseRun(attributes: Attributes): "user" | "ai" | null {
  if (hasMarkIn(PROPOSAL_INSERT_MARK, attributes) || INLINE_CODE_MARK in attributes) return null;
  return attributes[GENERATED_MARK] != null ? "ai" : "user";
}

/** Whether a paragraph's words are the User's: every one, some, or none (ordinary Notes). */
export function usersWordsIn(element: Y.XmlElement): NamedParagraph["users"] {
  let theirs = 0;
  let ai = 0;
  for (const { node } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    for (const run of node.toDelta() as { insert: unknown; attributes?: Attributes }[]) {
      if (typeof run.insert !== "string") continue;
      const whose = whoseRun(run.attributes ?? {});
      const counted = run.insert.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
      if (whose === "ai") ai += counted;
      else if (whose === "user") theirs += counted;
    }
  }
  if (theirs === 0) return null;
  return ai === 0 ? "wrote" : "changed";
}

/** Computes `NamedParagraph["users"]` for prose Blocks, honoring `allBlocks` on meeting Notes. */
export const blockUsersFor = (
  element: Y.XmlElement,
  users: NamedOptions["users"],
  added: boolean,
  title: boolean,
): NamedParagraph["users"] =>
  users && (!title || users.earlier)
    ? users.allBlocks
      ? added
        ? null
        : meetingUsersOf(element, users.earlier)
      : usersWordsIn(element)
    : null;

/** Enforces B1 protection and returns before-write fingerprints for in-place rewrites (#4270). */
export function prepareMeetingWrite(
  meetingNotes: boolean | undefined,
  blocks: Y.XmlFragment,
  note: NamedNote,
  placed: readonly NamedChange[],
  t: (key: MessageKey, params?: MessageParams) => string,
): Record<string, string> | undefined {
  if (!meetingNotes) return undefined;
  const blocked = protectedMeetingBlocks(blocks, note, placed);
  if (blocked.length > 0) throw meetingProtectedError(t, blocked);
  const taken = tablePartsTaken(blocks, note, placed).find((each) => holdsYours(each.parts));
  if (taken) {
    throw invalidNoteWrite(t, "keep-yours", "agents.propose.meetingKeepUserTable", {
      names: taken.names.join(t("agents.propose.namesJoin")),
      table: taken.table,
    });
  }
  return rewrittenBlockFingerprints(meetingNotes, blocks, note, placed);
}

/** Reports newly added and rewritten Blocks of a `meeting-notes` `propose_changes` call (#4270). */
export function reportMeetingWrite(
  meetingNotes: boolean | undefined,
  hears: CallHears | null | undefined,
  written: {
    kinds: readonly unknown[];
    beforeIds: ReadonlySet<string>;
    rewrittenBefore?: Record<string, string>;
  },
  writtenBlockIds: ReadonlySet<string>,
  request?: string,
  applied?: boolean,
): void {
  if (!meetingNotes || !hears?.meetingWrite || written.kinds.length === 0) return;
  hears.meetingWrite({
    addedBlockIds: [...writtenBlockIds].filter((id) => !written.beforeIds.has(id)),
    ...(written.rewrittenBefore && { rewrittenBefore: written.rewrittenBefore }),
    ...(request !== undefined && { request }),
    ...(applied !== undefined && { applied }),
  });
}
