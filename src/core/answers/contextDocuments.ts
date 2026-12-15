/**
 * Guards for avoiding full `documents.names()` reads when a Note or conversation history has no
 * Citations, quotes or figures that need live Document names (#4411, #462).
 */
import * as Y from "yjs";
import { CALCULATED_FIGURE_NODE, CITATION_NODE, type ConversationMessage } from "../api";

export function blocksNeedDocuments(blocks: Y.XmlFragment): boolean {
  for (const each of blocks.createTreeWalker(() => true)) {
    if (
      each instanceof Y.XmlElement &&
      (each.nodeName === CITATION_NODE || each.nodeName === CALCULATED_FIGURE_NODE)
    ) {
      return true;
    }
    if (each instanceof Y.XmlText) {
      for (const op of each.toDelta() as { attributes?: Record<string, unknown> }[]) {
        if (op.attributes && ("claimCheck" in op.attributes || "figureCheck" in op.attributes)) {
          return true;
        }
      }
    }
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
