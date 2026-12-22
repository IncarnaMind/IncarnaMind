import type * as Y from "yjs";
import { MIND_SETTINGS_FIELD } from "../core/api";
import { isRecord } from "./record";

const REDLINE_KEY = "redline";

/** What a redline Note compares between two versions of a Word Document (#1259). */
export interface WordRedlineInfo {
  documentId: string;
  documentName: string;
  earlierHash: string;
  currentHash: string;
  earlierDraft: number;
  currentDraft: number;
  earlierAt: string;
  currentAt: string;
  /** Draft 1 was kept as its text alone: only the words are compared, not the formatting. */
  wordsOnly: boolean;
}

function readWordRedline(value: unknown): WordRedlineInfo | null {
  if (!isRecord(value)) return null;
  const {
    documentId,
    documentName,
    earlierHash,
    currentHash,
    earlierDraft,
    currentDraft,
    earlierAt,
    currentAt,
  } = value;
  if (
    typeof documentId !== "string" ||
    documentId === "" ||
    typeof documentName !== "string" ||
    typeof earlierHash !== "string" ||
    earlierHash === "" ||
    typeof currentHash !== "string" ||
    currentHash === "" ||
    typeof earlierDraft !== "number" ||
    !Number.isInteger(earlierDraft) ||
    earlierDraft < 1 ||
    typeof currentDraft !== "number" ||
    !Number.isInteger(currentDraft) ||
    currentDraft < 1 ||
    typeof earlierAt !== "string" ||
    typeof currentAt !== "string"
  ) {
    return null;
  }
  return {
    documentId,
    documentName,
    earlierHash,
    currentHash,
    earlierDraft,
    currentDraft,
    earlierAt,
    currentAt,
    wordsOnly: value.wordsOnly === true,
  };
}

export function redlineInSettings(settings: Y.Map<unknown>): WordRedlineInfo | null {
  return readWordRedline(settings.get(REDLINE_KEY));
}

export function redlineOf(doc: Y.Doc): WordRedlineInfo | null {
  return redlineInSettings(doc.getMap<unknown>(MIND_SETTINGS_FIELD));
}

export function setRedline(doc: Y.Doc, info: WordRedlineInfo): void {
  doc.getMap<unknown>(MIND_SETTINGS_FIELD).set(REDLINE_KEY, info);
}

export function observeRedline(doc: Y.Doc, onChange: () => void): () => void {
  const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  const handler = (event: Y.YMapEvent<unknown>) => {
    if (event.keysChanged.has(REDLINE_KEY)) onChange();
  };
  settings.observe(handler);
  return () => settings.unobserve(handler);
}
