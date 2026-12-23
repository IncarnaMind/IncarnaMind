/**
 * Guards for avoiding full `documents.names()` reads when a Note or conversation history is proven
 * to hold nothing that `readMind` or conversation context names from live Documents (#4411, #462).
 * Uses an allowlist: any node kind, element attribute, or text mark not proven safe returns `true`.
 */
import * as Y from "yjs";
import { MAIL_QUOTE_ATTRIBUTE } from "../../shared/mailThread";
import {
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  COMMENT_MARK,
  type ConversationMessage,
  GENERATED_MARK,
  IMAGE_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MISSING_NUMBER_NODE,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PAGE_BREAK_NODE,
  PARAGRAPH_FORMAT_ATTRIBUTE,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  QUESTION_BLOCK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TABLE_OF_CONTENTS_NODE,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_LOOK_ATTRIBUTE,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../api";

const SAFE_ELEMENTS = new Set<string>([
  "paragraph",
  "heading",
  "codeBlock",
  "blockMath",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
  "blockquote",
  "horizontalRule",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
  QUESTION_BLOCK,
  ANSWER_BLOCK,
  TABLE_OF_CONTENTS_NODE,
  NOTE_TAB_NODE,
  IMAGE_NODE,
  PICTURE_NODE,
  "inlineMath",
  "hardBreak",
  PAGE_BREAK_NODE,
  MISSING_NUMBER_NODE,
]);

const SAFE_ELEMENT_ATTRS = new Set<string>([
  BLOCK_ID_ATTRIBUTE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  PARAGRAPH_FORMAT_ATTRIBUTE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  WORD_LOOK_ATTRIBUTE,
  "level",
  "language",
  "latex",
  "start",
  "checked",
  "colspan",
  "rowspan",
  "colwidth",
  "align",
  "src",
  "alt",
  "width",
  "height",
  "status",
  "generatedMarks",
  "answerId",
  "questionId",
  "numbering",
  "customNumbering",
  "caption",
  "textAlign",
  "indent",
  MAIL_QUOTE_ATTRIBUTE,
]);

const SAFE_TEXT_MARKS = new Set<string>([
  "bold",
  "italic",
  "strike",
  "underline",
  "highlight",
  "code",
  "link",
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  SUPERSCRIPT_MARK,
  SUBSCRIPT_MARK,
  GENERATED_MARK,
  PROPOSAL_INSERT_MARK,
  PROPOSAL_DELETE_MARK,
  COMMENT_MARK,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
]);

const SAFE_KEYED_MARK_PREFIXES = [
  `${COMMENT_MARK}--`,
  `${PROPOSAL_INSERT_MARK}--`,
  `${PROPOSAL_DELETE_MARK}--`,
] as const;

function isSafeTextMark(key: string): boolean {
  if (SAFE_TEXT_MARKS.has(key)) return true;
  return SAFE_KEYED_MARK_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function blocksNeedDocuments(blocks: Y.XmlFragment): boolean {
  for (const each of blocks.createTreeWalker(() => true)) {
    if (each instanceof Y.XmlElement) {
      if (!SAFE_ELEMENTS.has(each.nodeName)) return true;
      for (const attr of Object.keys(each.getAttributes())) {
        if (!SAFE_ELEMENT_ATTRS.has(attr)) return true;
      }
      continue;
    }
    if (each instanceof Y.XmlText) {
      for (const op of each.toDelta() as {
        insert?: unknown;
        attributes?: Record<string, unknown>;
      }[]) {
        if (typeof op.insert !== "string") return true;
        if (op.attributes) {
          for (const key of Object.keys(op.attributes)) {
            if (!isSafeTextMark(key)) return true;
          }
        }
      }
      continue;
    }
    return true;
  }
  return false;
}

export function messagesNeedDocuments(messages: readonly ConversationMessage[]): boolean {
  for (const message of messages) {
    if (message.kind === "question" && message.quotes.length > 0) return true;
    if (message.kind === "answer" && (message.citations.length > 0 || message.figures.length > 0)) {
      return true;
    }
  }
  return false;
}
