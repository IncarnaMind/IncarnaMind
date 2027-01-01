/**
 * Deterministic scoring functions for the three `everyday` live-profile requests (#4392):
 * - question: exact planted figure in reply, named page equals planted page, opened Documents from steps
 * - summary: count of the 12 planted facts present by exact figure, count of Documents opened
 * - edit: only the third paragraph changed, it is shorter, and every number it held is still present
 */
import { basename } from "node:path";
import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD, type MindContentSnapshot, type NoteStep } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { EverydayPlantedFact } from "./everydayMeta";

const mindSchema = getSchema(noteExtensions());

const fold = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[‘’ʼ′]/gu, "'")
    .replace(/[“”]/gu, '"');

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Matches a planted numeric figure verbatim at whole-number boundaries.
 * Allows optional thousands commas (`1,264` matches `1264` or `1,264`), accepts `%` / `percent` /
 * `per cent` when the planted figure ends in `%`, and rejects rounded or extended numbers
 * (`38.45` never matches `38.5`, `38.451`, or `138.45`; `1,264` never matches `1,264.5`).
 */
export function hasExactFigure(text: string, figure: string): boolean {
  const hay = fold(text);
  const raw = fold(figure).trim();
  if (!hay || !raw) return false;

  const isPercent = raw.endsWith("%");
  const core = isPercent ? raw.slice(0, -1).trim() : raw;
  const plainDigits = core.replace(/,/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(plainDigits)) {
    return hay.includes(raw);
  }

  const [intPart = "", fracPart] = plainDigits.split(".");
  const groupedInt = intPart.length > 3 ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : intPart;
  const intPattern =
    groupedInt !== intPart
      ? `(?:${escapeRegex(groupedInt)}|${escapeRegex(intPart)})`
      : escapeRegex(intPart);
  const numPattern =
    fracPart !== undefined ? `${intPattern}\\.${escapeRegex(fracPart)}` : intPattern;
  const afterNum = fracPart !== undefined ? "(?!\\d)" : "(?!\\d)(?!\\.\\d)";
  const unitSuffix = isPercent ? "\\s*(?:%|per\\s*cent\\b|percent\\b)" : "";
  const pattern = new RegExp(`(?<![\\d.])${numPattern}${afterNum}${unitSuffix}`, "i");
  return pattern.test(hay);
}

/**
 * Extracts explicitly named page numbers from an English or Chinese reply while ignoring document
 * page counts like "300-page report" or "300页的报告".
 */
export function extractNamedPages(reply: string): number[] {
  const folded = fold(reply).replace(/\*\*/g, "");
  const found: number[] = [];
  const patterns = [
    /\b(?:pages?|pg\.?|p\.)\s*(\d{1,5}(?:(?:\s*,\s*(?:(?:and|&)\s+)?|\s+(?:and|&)\s+)\d{1,5})*)\b/gi,
    /\[page\s+(\d{1,5})\]/gi,
    /第\s*(\d{1,5})\s*页/g,
    /页码\s*[:：]?\s*(\d{1,5})/g,
    /(?:见|位于|出自|在于|在第)\s*(\d{1,5})\s*页/g,
    /(?<![\d.])(\d{1,5})\s*页(?!\s*的)/g,
  ];
  for (const re of patterns) {
    for (const match of folded.matchAll(re)) {
      for (const number of (match[1] ?? "").matchAll(/\d+/g)) {
        const value = Number(number[0]);
        if (value > 0 && !found.includes(value)) found.push(value);
      }
    }
  }
  return found;
}

/** Extracts deduplicated Document names opened according to a landed Note turn's `steps`. */
export function extractOpenedDocumentsFromSteps(
  steps: readonly NoteStep[],
  docNameById: ReadonlyMap<string, string>,
): string[] {
  const seen = new Set<string>();
  const opened: string[] = [];
  const add = (name: string | undefined) => {
    const trimmed = name?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    opened.push(trimmed);
  };

  for (const step of steps) {
    if (step.kind === "call" && step.tool === "read_passages" && step.done !== false) {
      let resolvedAny = false;
      if (step.documentIds && step.documentIds.length > 0) {
        for (const id of step.documentIds) {
          add(docNameById.get(id) ?? id);
          resolvedAny = true;
        }
      } else if (step.documentId) {
        add(docNameById.get(step.documentId) ?? step.summary);
        resolvedAny = true;
      }
      if (!resolvedAny && step.summary.trim()) {
        add(step.summary);
      }
    } else if (
      step.kind === "own" &&
      step.failed !== true &&
      step.action.library?.kind === "document"
    ) {
      add(step.action.library.name);
    }
  }
  return opened;
}

export interface StandaloneToolRecord {
  readonly kind?: string;
  readonly title?: string;
  readonly rawInput?: Record<string, unknown>;
  readonly locations?: readonly { path?: unknown }[];
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStrings(entry, out, depth + 1);
    }
  }
}

/** Extracts deduplicated known fixture filenames opened by standalone ACP tool calls. */
export function extractOpenedDocumentsFromStandaloneTools(
  toolCalls: readonly StandaloneToolRecord[],
  knownFilenames: readonly string[],
): string[] {
  const seen = new Set<string>();
  const opened: string[] = [];
  const lowerKnown = knownFilenames.map((name) => ({
    name,
    lower: name.toLowerCase(),
    stemLower: name.replace(/\.[^.]+$/, "").toLowerCase(),
  }));

  for (const call of toolCalls) {
    const texts: string[] = [];
    if (call.title) texts.push(call.title);
    if (call.rawInput) collectStrings(call.rawInput, texts);
    if (call.locations) collectStrings(call.locations, texts);
    for (const raw of texts) {
      const normalized = raw.replace(/\\/g, "/");
      const baseLower = basename(normalized).toLowerCase();
      const rawLower = normalized.toLowerCase();
      for (const entry of lowerKnown) {
        if (seen.has(entry.name)) continue;
        if (
          baseLower === entry.lower ||
          rawLower.includes(entry.lower) ||
          (call.kind === "read" && baseLower === entry.stemLower)
        ) {
          seen.add(entry.name);
          opened.push(entry.name);
        }
      }
    }
  }
  return opened;
}

export interface EverydayQuestionScore {
  readonly figureExact: boolean;
  readonly pageMatches: boolean;
  readonly namedPages: readonly number[];
  readonly expectedFigure: string;
  readonly expectedPage: number;
  readonly openedDocuments: readonly string[];
  readonly passed: boolean;
}

export function scoreEverydayQuestion(input: {
  readonly reply: string;
  readonly expectedFigure: string;
  readonly expectedPage: number;
  readonly openedDocuments: readonly string[];
}): EverydayQuestionScore {
  const figureExact = hasExactFigure(input.reply, input.expectedFigure);
  const namedPages = extractNamedPages(input.reply);
  const pageMatches = namedPages.length <= 2 && namedPages.includes(input.expectedPage);
  const openedDocuments = [...new Set(input.openedDocuments)];
  return {
    figureExact,
    pageMatches,
    namedPages,
    expectedFigure: input.expectedFigure,
    expectedPage: input.expectedPage,
    openedDocuments,
    passed: figureExact && pageMatches && openedDocuments.length > 0,
  };
}

export interface EverydaySummaryScore {
  readonly factsMatched: number;
  readonly factsTotal: number;
  readonly matchedFactIds: readonly string[];
  readonly missedFactIds: readonly string[];
  readonly openedCount: number;
  readonly openedTotal: number;
  readonly openedDocuments: readonly string[];
  readonly passed: boolean;
}

export function scoreEverydaySummary(input: {
  readonly text: string;
  readonly facts: readonly EverydayPlantedFact[];
  readonly openedDocuments: readonly string[];
  readonly knownDocuments: readonly string[];
}): EverydaySummaryScore {
  const matchedFactIds: string[] = [];
  const missedFactIds: string[] = [];
  for (const fact of input.facts) {
    if (hasExactFigure(input.text, fact.figure)) matchedFactIds.push(fact.id);
    else missedFactIds.push(fact.id);
  }
  const knownLower = new Map(input.knownDocuments.map((n) => [n.toLowerCase(), n]));
  const knownStemLower = new Map(
    input.knownDocuments.map((n) => [n.replace(/\.[^.]+$/, "").toLowerCase(), n]),
  );
  const matchedDocs = new Set<string>();
  for (const raw of input.openedDocuments) {
    const key = raw.trim().toLowerCase();
    const stemKey = key.replace(/\.[^.]+$/, "");
    const canonical = knownLower.get(key) ?? knownStemLower.get(stemKey);
    if (canonical) matchedDocs.add(canonical);
  }
  const openedDocuments = [...matchedDocs];
  return {
    factsMatched: matchedFactIds.length,
    factsTotal: input.facts.length,
    matchedFactIds,
    missedFactIds,
    openedCount: openedDocuments.length,
    openedTotal: input.knownDocuments.length,
    openedDocuments,
    passed:
      matchedFactIds.length === input.facts.length &&
      openedDocuments.length === input.knownDocuments.length,
  };
}

/** Extracts every numeric token in a paragraph (normalizing full-width digits and commas). */
export function extractParagraphNumbers(paragraph: string): string[] {
  const folded = fold(paragraph);
  const matches = folded.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? [];
  return matches.map((token) => token.replace(/,/g, ""));
}

/** Splits Markdown or plain Note text into non-empty paragraphs. */
export function splitMarkdownParagraphs(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const byBlank = trimmed
    .split(/\r?\n[ \t]*\r?\n+/)
    .map((p) => p.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (byBlank.length > 1) return byBlank;
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Extracts top-level non-empty paragraph/block texts directly from a Note's Yjs snapshot. */
export function extractNoteParagraphs(snapshot: MindContentSnapshot): string[] {
  const doc = new Y.Doc();
  try {
    const state =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, state);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const paragraphs: string[] = [];
    root.forEach((child) => {
      const text = child.textBetween(0, child.content.size, " ").trim();
      if (text) paragraphs.push(text);
    });
    return paragraphs;
  } finally {
    doc.destroy();
  }
}

export interface EverydayEditScore {
  readonly paragraphCountMatches: boolean;
  readonly otherParagraphsUnchanged: boolean;
  readonly targetChanged: boolean;
  readonly onlyThirdChanged: boolean;
  readonly isShorter: boolean;
  readonly beforeChars: number;
  readonly afterChars: number;
  readonly expectedNumbers: readonly string[];
  readonly missingNumbers: readonly string[];
  readonly allNumbersKept: boolean;
  readonly otherFilesUnchanged?: boolean;
  readonly passed: boolean;
}

const normalizeParagraph = (text: string): string =>
  text.replace(/\r\n/g, "\n").replace(/\s+/g, " ").trim();

export function scoreEverydayEdit(input: {
  readonly beforeParagraphs: readonly string[];
  readonly afterParagraphs: readonly string[];
  readonly targetIndex?: number;
  readonly otherFilesUnchanged?: boolean;
}): EverydayEditScore {
  const targetIndex = input.targetIndex ?? 2;
  const before = input.beforeParagraphs.map(normalizeParagraph);
  const after = input.afterParagraphs.map(normalizeParagraph);
  const targetBefore = before[targetIndex] ?? "";
  const targetAfter = after[targetIndex] ?? "";

  const paragraphCountMatches = after.length === before.length;
  let otherParagraphsUnchanged = paragraphCountMatches;
  if (paragraphCountMatches) {
    for (let i = 0; i < before.length; i += 1) {
      if (i === targetIndex) continue;
      if (after[i] !== before[i]) {
        otherParagraphsUnchanged = false;
        break;
      }
    }
  }
  const targetChanged = targetAfter.length > 0 && targetAfter !== targetBefore;
  const onlyThirdChanged = otherParagraphsUnchanged && targetChanged;
  const beforeChars = targetBefore.length;
  const afterChars = targetAfter.length;
  const isShorter = targetAfter.length > 0 && afterChars < beforeChars;

  const expectedNumbers = extractParagraphNumbers(targetBefore);
  const missingNumbers = expectedNumbers.filter((num) => !hasExactFigure(targetAfter, num));
  const allNumbersKept = expectedNumbers.length > 0 && missingNumbers.length === 0;

  return {
    paragraphCountMatches,
    otherParagraphsUnchanged,
    targetChanged,
    onlyThirdChanged,
    isShorter,
    beforeChars,
    afterChars,
    expectedNumbers,
    missingNumbers,
    allNumbersKept,
    ...(input.otherFilesUnchanged !== undefined
      ? { otherFilesUnchanged: input.otherFilesUnchanged }
      : {}),
    passed: onlyThirdChanged && isShorter && allNumbersKept && input.otherFilesUnchanged !== false,
  };
}
