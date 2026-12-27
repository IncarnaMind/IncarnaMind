/**
 * Sentences written by IncarnaMind itself from its own record (such as an AI use statement), stored
 * in the Note's own Yjs settings so they aren't counted as unchecked on Home, on the Check button
 * or in the export warning while they still read as written (#4872). Any sentence the User adds or
 * edits gets a new Block id or sentence key and counts as in any Note.
 */
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, MIND_SETTINGS_FIELD } from "../core/api";
import { checkableSentenceSpans, claimSentenceFrame } from "./claimSentences";
import { blockLineKey, sentenceKey } from "./mindCheck";

export const APP_RECORD_LINES_KEY = "appRecordLines";

const SKIP_BLOCKS: ReadonlySet<string> = new Set([
  "question",
  "codeBlock",
  "blockMath",
  "tableHeader",
]);

function collectKeys(element: Y.XmlElement, keys: Set<string>): void {
  if (SKIP_BLOCKS.has(element.nodeName)) return;
  if (element.nodeName === "paragraph" || element.nodeName === "heading") {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || id === "") return;
    let text = "";
    for (const child of element.toArray()) {
      if (child instanceof Y.XmlText) text += child.toString();
    }
    if (text === "") return;
    const frame = claimSentenceFrame([{ kind: "text", text, from: 1, to: 1 + text.length }], {});
    for (const span of checkableSentenceSpans(frame)) {
      keys.add(blockLineKey(id, sentenceKey(span.text)));
    }
    return;
  }
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) collectKeys(child, keys);
  }
}

/** Records the Note's current app-written sentences in its Yjs settings inside the same transaction. */
export function writeAppRecordLines(doc: Y.Doc, note: Y.XmlFragment): void {
  const keys = new Set<string>();
  for (const child of note.toArray()) {
    if (child instanceof Y.XmlElement) collectKeys(child, keys);
  }
  doc.getMap(MIND_SETTINGS_FIELD).set(APP_RECORD_LINES_KEY, [...keys]);
}

/** Whether the Note was marked as made by the app from its own record. */
export function isAppRecordNote(doc: Y.Doc): boolean {
  return Array.isArray(doc.getMap(MIND_SETTINGS_FIELD).get(APP_RECORD_LINES_KEY));
}

/** The `blockId:sentenceKey` entries of lines still left out because the app wrote them. */
export function appRecordLinesOf(doc: Y.Doc): Set<string> {
  const value = doc.getMap(MIND_SETTINGS_FIELD).get(APP_RECORD_LINES_KEY);
  if (!Array.isArray(value)) return new Set();
  return new Set(value.filter((each): each is string => typeof each === "string"));
}

/** Whether a sentence in `blockId` with `key` still reads as the app wrote it. */
export const isAppRecordLine = (
  lines: ReadonlySet<string> | undefined,
  blockId: string,
  key: string,
): boolean =>
  lines !== undefined && lines.size > 0 && blockId !== "" && lines.has(blockLineKey(blockId, key));
