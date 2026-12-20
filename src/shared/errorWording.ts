/**
 * How an error's wording (src/core/errors.ts) crosses from the main process to the window (#627).
 * Electron hands the window only the error's text, so the wording rides after its sentence as one
 * tagged line of JSON. The log keeps a message's first line, so it keeps the sentence alone.
 */
import { type ErrorWording, isRecord, TranslatableError } from "../core/errors";
import { en } from "./i18n/en";
import type { MessageKey } from "./i18n/types";

const TAG = "\n⁣wording:";
const PATH_TAG = "\n⁣path:";

const nonEmptyPath = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** The real file or folder path the error itself carries (`dest`, `path`, or `file`); null when absent. */
export function errorPathOf(error: unknown): string | null {
  if (!isRecord(error)) return null;
  return nonEmptyPath(error.dest) ?? nonEmptyPath(error.path) ?? nonEmptyPath(error.file);
}

/**
 * The error to throw to the window: one with a wording or a real file path carries it after its
 * sentence as a tagged line; any other is returned as it was.
 */
export function errorForWindow(error: unknown): unknown {
  const wording = error instanceof TranslatableError ? error.wording : null;
  const path = error instanceof Error ? errorPathOf(error) : null;
  if (!wording && !path) return error;
  const base = error instanceof Error ? error.message : String(error);
  const suffix =
    (path ? `${PATH_TAG}${JSON.stringify(path)}` : "") +
    (wording ? `${TAG}${JSON.stringify(wording)}` : "");
  const told = new Error(`${base}${suffix}`);
  if (error instanceof Error) {
    told.name = error.name;
    if (error.stack) told.stack = error.stack;
  }
  return told;
}

/** Takes the wording off an error's text. A key this dictionary doesn't know leaves the sentence alone. */
export function takeWording(text: string): { sentence: string; wording: ErrorWording | null } {
  const at = text.lastIndexOf(TAG);
  if (at < 0) return { sentence: text, wording: null };
  return { sentence: text.slice(0, at), wording: wordingOf(text.slice(at + TAG.length)) };
}

/** Takes a carried file or folder path off an error's text. */
export function takePath(text: string): { sentence: string; path: string | null } {
  const at = text.lastIndexOf(PATH_TAG);
  if (at < 0) return { sentence: text, path: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(at + PATH_TAG.length));
  } catch {
    parsed = null;
  }
  return { sentence: text.slice(0, at), path: nonEmptyPath(parsed) };
}

export function wordingOf(json: string): ErrorWording | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.key !== "string" || !isMessageKey(value.key)) return null;
  if (value.values === undefined) return { key: value.key };
  if (!isRecord(value.values)) return null;
  const values: Record<string, string | number> = {};
  for (const [name, each] of Object.entries(value.values)) {
    if (typeof each !== "string" && typeof each !== "number") return null;
    values[name] = each;
  }
  return { key: value.key, values };
}

const isMessageKey = (key: string): key is MessageKey => Object.hasOwn(en, key);
