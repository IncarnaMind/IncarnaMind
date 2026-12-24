import { WORD_BLOCK_NODE } from "../core/api";
import type { ListBlock } from "./referenceList";
import { readWordAtom } from "./wordFiles";

/**
 * A Block kept as its Word file has it, as a reference list reads it; null for any other. Zotero
 * and EndNote write a list as one field over its paragraphs, each a Block here, and Word its own in
 * a content control with its heading, one Block with a line for each paragraph.
 */
export function keptBlockOf(name: string, attributes: Record<string, unknown>): ListBlock | null {
  if (name !== WORD_BLOCK_NODE) return null;
  const { id } = attributes;
  const { kind, text, info } = readWordAtom(attributes);
  const holdsText = (kind === "field" || kind === "control") && info?.field !== "TOC";
  return holdsText && typeof id === "string" && text.trim() !== ""
    ? { id, heading: false, text, kept: true }
    : null;
}
