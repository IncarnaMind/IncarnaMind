import * as Y from "yjs";
import { textOriginOf } from "../../shared/textOrigins";
import { ANSWER_BLOCK, BLOCK_ID_ATTRIBUTE, GENERATED_MARK } from "../api";
import { layout } from "../proposals/write";
import type { TextOrigin } from "./read";

interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

export const blockIdOf = (element: Y.XmlElement): string | null => {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" && id !== "" ? id : null;
};

/** Whose words `element` holds; null for the User's. A list's or a table's own Block has no origin: its lines do. */
export function blockOrigin(fragment: Y.XmlFragment, element: Y.XmlElement): TextOrigin | null {
  let top = element;
  for (;;) {
    const id = blockIdOf(top);
    if (fragment.doc && id !== null && textOriginOf(fragment.doc, id) !== null) return "other";
    if (!(top.parent instanceof Y.XmlElement)) break;
    top = top.parent;
  }
  return top.nodeName === ANSWER_BLOCK ? "ai" : null;
}

export function holdsAiText(element: Y.XmlElement, from: number, to: number): boolean {
  for (const { node, start } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    let offset = start;
    const runs: Run[] = node.toDelta();
    for (const run of runs) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      if (run.attributes?.[GENERATED_MARK] && offset < to && offset + length > from) return true;
      offset += length;
    }
  }
  return false;
}
