import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  type NoteComposedRequest,
  type NoteSelectionBlock,
  PICTURE_NODE,
  QUESTION_BLOCK,
} from "../../core/api";
import { InvalidInputError } from "../../core/errors";
import type { Language } from "../../core/language";
import { translate } from "../../shared/i18n";
import { MAX_NOTE_ASK_CHARS } from "../../shared/noteAsk";
import { NODE_CHARACTER, TEXT_BLOCKS } from "../../shared/proposals";
import { inHiddenBlock } from "./editor/hiddenProposalRanges";
import { hiddenProposalRanges, visibleTextBetween } from "./editor/proposalRewrites";
import { isQuestionFolded } from "./editor/questionFold";

/** Whether typed words or a selected quote exceeds `MAX_NOTE_ASK_CHARS` (#822). */
export const isNoteAskOverLimit = (typed: string, quote = ""): boolean =>
  typed.length > MAX_NOTE_ASK_CHARS || quote.length > MAX_NOTE_ASK_CHARS;

/** Reports `error.agent.selectionTooLong` and returns true when a selection exceeds `MAX_NOTE_ASK_CHARS` (#822). */
export function refuseLongSelection(
  text: string,
  reportError: (error: unknown) => void,
  byCodePoints = false,
): boolean {
  const length = byCodePoints ? [...text.trim()].length : text.length;
  if (length <= MAX_NOTE_ASK_CHARS) return false;
  reportError(new InvalidInputError({ key: "error.agent.selectionTooLong" }));
  return true;
}

/** Builds the request text and structured app-composed payload for a selection toolbar action (#822). */
export function selectionEditRequest(
  ownAi: "improve" | "shorten" | "translate" | "edit",
  instruction: string | undefined,
  interfaceLanguage: Language,
): { words: string; composed?: NoteComposedRequest } {
  if (ownAi === "edit") return { words: (instruction ?? "").trim() };
  if (ownAi === "translate") {
    const target = instruction?.trim() ?? "";
    if (target === "") return { words: "" };
    return {
      words: translate(interfaceLanguage, "noteAsk.action.translate", { language: target }),
      composed: { kind: "selection", action: "translate", language: target, interfaceLanguage },
    };
  }
  return {
    words: translate(interfaceLanguage, `noteAsk.action.${ownAi}` as "noteAsk.action.improve"),
    composed: { kind: "selection", action: ownAi, interfaceLanguage },
  };
}
const CARET_WORDS = 80;

const caretLeaf = (node: ProseMirrorNode) => (node.type.name === "hardBreak" ? " " : "");

function caretTextOf(state: EditorState, node: ProseMirrorNode, pos: number): string {
  if (node.attrs[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false) return "";
  if (node.isTextblock) {
    return visibleTextBetween(state, pos, pos + node.nodeSize, " ", caretLeaf);
  }
  if (node.isLeaf) return "";
  const parts: string[] = [];
  let childPos = pos + 1;
  node.forEach((child) => {
    const piece = caretTextOf(state, child, childPos);
    if (piece !== "") parts.push(piece);
    childPos += child.nodeSize;
  });
  return parts.join(" ");
}

/** The opening words of the paragraph the cursor is in, with nothing selected: where to write. */
export function caretOf(state: EditorState): string {
  const { empty, $from } = state.selection;
  if (!empty || $from.depth === 0) return "";
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    if ($from.node(depth).attrs[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false) return "";
  }
  return caretTextOf(state, state.doc.child($from.index(0)), $from.before(1))
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, CARET_WORDS);
}

/**
 * An inline node in the text around a selection, as the core reads it there
 * (src/core/agents/access.ts): a line break as a space, anything else (a Citation, a footnote) as
 * one mark, so a change that drops it is a change outside the selection.
 */
const leafOf = (node: ProseMirrorNode) => (node.type.name === "hardBreak" ? " " : NODE_CHARACTER);

const NON_PROSE_BLOCKS: ReadonlySet<string> = new Set(["codeBlock", "blockMath", "horizontalRule"]);

const isNamedWholeBlock = (name: string, isTop: boolean, inTable: boolean): boolean =>
  !inTable &&
  (NON_PROSE_BLOCKS.has(name) || (isTop && (name === PICTURE_NODE || name === CHART_NODE)));

/**
 * The words selected in the Note, as a request's context: their text, and for each named inner
 * Block they are in (matching `namedBlocksOf` in core) its plain text before and after them,
 * which a change inside leaves alone. Null when nothing is selected.
 */
export function selectedForRequest(
  state: EditorState,
): { quote: string; selection: NoteSelectionBlock[] } | null {
  const { selection: pmSelection, doc } = state;
  if (pmSelection.empty) return null;
  const hidden = hiddenProposalRanges(state);
  const selection: NoteSelectionBlock[] = [];
  let skippedFolded = false;
  const quoteParts: string[] = [];

  const pushBlock = (node: ProseMirrorNode, pos: number, from: number, to: number) => {
    if (inHiddenBlock(hidden, pos)) {
      skippedFolded = true;
      return;
    }
    const blockId = node.attrs[BLOCK_ID_ATTRIBUTE];
    if (typeof blockId !== "string" || blockId === "") return;
    if (node.isLeaf) {
      if (from <= pos && pos + node.nodeSize <= to) {
        selection.push({ blockId, before: "", after: "" });
      }
      return;
    }
    if (node.content.size === 0) return;
    const start = pos + 1;
    const end = pos + node.nodeSize - 1;
    if (end <= from || start >= to) return;
    const allowFallback = visibleTextBetween(state, start, end, " ", leafOf, false) === "";
    selection.push({
      blockId,
      before: visibleTextBetween(state, start, Math.max(start, from), " ", leafOf, allowFallback),
      after: visibleTextBetween(state, Math.min(end, to), end, " ", leafOf, allowFallback),
    });
    const piece = visibleTextBetween(
      state,
      Math.max(start, from),
      Math.min(end, to),
      " ",
      "",
    ).trim();
    if (piece !== "") quoteParts.push(piece);
  };

  const visit = (
    node: ProseMirrorNode,
    pos: number,
    from: number,
    to: number,
    isTop: boolean,
    inTable: boolean,
  ) => {
    if (pos + node.nodeSize <= from || pos >= to) return;
    const name = node.type.name;
    if (name === QUESTION_BLOCK) return;
    if (
      name === ANSWER_BLOCK &&
      typeof node.attrs.questionId === "string" &&
      isQuestionFolded(state, node.attrs.questionId)
    ) {
      skippedFolded = true;
      return;
    }
    if (TEXT_BLOCKS.has(name) || isNamedWholeBlock(name, isTop, inTable)) {
      pushBlock(node, pos, from, to);
      return;
    }
    const nextInTable = inTable || name === "table";
    let offset = pos + 1;
    node.forEach((child) => {
      visit(child, offset, from, to, false, nextInTable);
      offset += child.nodeSize;
    });
  };

  if (pmSelection instanceof CellSelection) {
    pmSelection.forEachCell((cell, cellPos) => {
      const from = cellPos + 1;
      const to = cellPos + cell.nodeSize - 1;
      let offset = from;
      cell.forEach((child) => {
        visit(child, offset, from, to, false, true);
        offset += child.nodeSize;
      });
    });
    const quote = quoteParts.join(" ").trim();
    return quote !== "" && selection.length > 0 ? { quote, selection } : null;
  }

  const { from, to } = pmSelection;
  doc.forEach((child, offset) => {
    visit(child, offset, from, to, true, false);
  });
  const quote = skippedFolded
    ? quoteParts.join(" ").trim()
    : visibleTextBetween(state, from, to, " ", "").trim();
  return quote !== "" && selection.length > 0 ? { quote, selection } : null;
}
