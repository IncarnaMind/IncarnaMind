/**
 * Compares surviving check-record explanations against walled Documents' text when a known read
 * list leaves out a kept-inside Document (#4837). Lazy-loaded once per check record build so
 * Notes without walls pay zero cost and Notes with walls pay one indexed pass plus O(words) checks.
 */

import type { SentenceItem } from "./read";
import { isWallBlocked, NO_READING_REASONS, visibleQuoteFallback, type WallGate } from "./wallGate";

export interface WalledDocumentText {
  id: string;
  name: string;
  text: string;
}

export interface WalledTextChecker {
  repeatsWalledText(
    explanation: string | null | undefined,
    allowedTexts: readonly (string | null | undefined)[],
    openDocumentIds: readonly string[],
  ): boolean;
}

const STOPWORDS = new Set(
  (
    "the and for that this with from not are was were been being have has had will would can " +
    "could may might should does did its their our your they them there here than then when " +
    "where which who what how all any each more most other some such only also very just about " +
    "into over after before between under through during per but because while both same " +
    "according stated states says said shows shown confirms confirmed notes noted report " +
    "document documents passage passages section table page pages part figure note"
  ).split(" "),
);

const TOKEN_RE = /[a-z0-9]+(?:[.,][0-9]+)*|[\u4e00-\u9fff]+/gu;
const HAN_RE = /[\u4e00-\u9fff]/u;
const DIGIT_RE = /[0-9]/;
const EXTENSION_RE = /\.[a-z0-9]{1,8}$/i;

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.toLowerCase().matchAll(TOKEN_RE)) {
    tokens.push(match[0].replace(/,(?=\d{3}\b)/g, ""));
  }
  return tokens;
}

const isContentToken = (token: string): boolean =>
  HAN_RE.test(token) || DIGIT_RE.test(token) || (token.length >= 3 && !STOPWORDS.has(token));

const isWordContentToken = (token: string): boolean =>
  HAN_RE.test(token) || (!DIGIT_RE.test(token) && token.length >= 3 && !STOPWORDS.has(token));

function addTextShingles(text: string, out: Set<string>): void {
  const tokens = tokenize(text);
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i] as string;
    if (HAN_RE.test(a) && a.length >= 4) {
      for (let j = 0; j + 4 <= a.length; j++) out.add(`c:${a.slice(j, j + 4)}`);
    }
    if (i + 1 < tokens.length) {
      const b = tokens[i + 1] as string;
      const aDigit = DIGIT_RE.test(a);
      const bDigit = DIGIT_RE.test(b);
      if ((aDigit && (bDigit || isWordContentToken(b))) || (bDigit && isWordContentToken(a))) {
        out.add(`2:${a} ${b}`);
      }
    }
    if (i + 2 < tokens.length) {
      const b = tokens[i + 1] as string;
      const c = tokens[i + 2] as string;
      const content =
        (isContentToken(a) ? 1 : 0) + (isContentToken(b) ? 1 : 0) + (isContentToken(c) ? 1 : 0);
      if (content >= 2) out.add(`3:${a} ${b} ${c}`);
    }
  }
}

function documentNameShingle(name: string): { key: string; wordCount: number } | null {
  const stem = name.trim().replace(EXTENSION_RE, "").trim();
  if (!stem) return null;
  const tokens = tokenize(stem);
  if (tokens.length === 0 || tokens.length > 4) return null;
  if (tokens.length === 1) {
    const only = tokens[0] as string;
    if (HAN_RE.test(only) ? only.length < 2 : !isContentToken(only) || only.length < 5) return null;
  } else if (!tokens.some(isContentToken)) {
    return null;
  }
  return { key: `n:${tokens.join(" ")}`, wordCount: tokens.length };
}

function addNameSpans(text: string, maxWords: number, out: Set<string>): void {
  if (maxWords <= 0) return;
  const tokens = tokenize(text);
  for (let i = 0; i < tokens.length; i++) {
    const first = tokens[i] as string;
    if (HAN_RE.test(first) && first.length >= 2) {
      const maxLen = Math.min(first.length, 8);
      for (let len = 2; len <= maxLen; len++) {
        for (let j = 0; j + len <= first.length; j++) out.add(`n:${first.slice(j, j + len)}`);
      }
    }
    let span = first;
    out.add(`n:${span}`);
    const limit = Math.min(tokens.length, i + maxWords);
    for (let k = i + 1; k < limit; k++) {
      span = `${span} ${tokens[k]}`;
      out.add(`n:${span}`);
    }
  }
}

export function createWalledTextChecker(deps: {
  walledDocuments: () => readonly WalledDocumentText[];
  readDocumentText?: (documentId: string) => WalledDocumentText | null;
}): WalledTextChecker {
  let loaded = false;
  let walledShingles: Set<string> | null = null;
  let maxNameWords = 0;
  const openCache = new Map<string, Set<string>>();

  const ensureIndex = (): Set<string> | null => {
    if (loaded) return walledShingles;
    loaded = true;
    const docs = deps.walledDocuments();
    if (docs.length === 0) return null;
    const index = new Set<string>();
    for (const doc of docs) {
      addTextShingles(doc.text, index);
      const nameKey = documentNameShingle(doc.name);
      if (nameKey) {
        index.add(nameKey.key);
        if (nameKey.wordCount > maxNameWords) maxNameWords = nameKey.wordCount;
      }
    }
    walledShingles = index.size > 0 ? index : null;
    return walledShingles;
  };

  const openShinglesFor = (documentId: string): Set<string> => {
    const cached = openCache.get(documentId);
    if (cached) return cached;
    const set = new Set<string>();
    const doc = deps.readDocumentText?.(documentId);
    if (doc) {
      addTextShingles(doc.text, set);
      addNameSpans(doc.text, maxNameWords, set);
      addNameSpans(doc.name, maxNameWords, set);
    }
    openCache.set(documentId, set);
    return set;
  };

  return {
    repeatsWalledText(explanation, allowedTexts, openDocumentIds) {
      const trimmed = explanation?.trim() ?? "";
      if (trimmed === "") return false;
      const index = ensureIndex();
      if (!index) return false;
      const expShingles = new Set<string>();
      addTextShingles(trimmed, expShingles);
      addNameSpans(trimmed, maxNameWords, expShingles);
      let hits: string[] | null = null;
      for (const shingle of expShingles) {
        if (index.has(shingle)) {
          hits ??= [];
          hits.push(shingle);
        }
      }
      if (!hits) return false;
      const allowed = new Set<string>();
      for (const text of allowedTexts) {
        if (!text) continue;
        addTextShingles(text, allowed);
        addNameSpans(text, maxNameWords, allowed);
      }
      const remaining = hits.filter((shingle) => !allowed.has(shingle));
      if (remaining.length === 0) return false;
      if (deps.readDocumentText && openDocumentIds.length > 0) {
        for (const shingle of remaining) {
          if (!openDocumentIds.some((id) => openShinglesFor(id).has(shingle))) return true;
        }
        return false;
      }
      return true;
    },
  };
}

/**
 * Post-passes `sentences` when `gate.hasWall` is true, withholding any surviving explanation that
 * repeats a walled Document's words even when the mark's known read list omitted that Document (#4837).
 */
export function applyWalledTextGate(
  sentences: readonly SentenceItem[],
  gate: WallGate,
  mindId: string,
  deps: {
    walledDocumentTexts?: (mindId: string) => readonly WalledDocumentText[];
    documentText?: (documentId: string) => WalledDocumentText | null;
  },
): void {
  if (!gate.hasWall || !deps.walledDocumentTexts) return;
  const checker = createWalledTextChecker({
    walledDocuments: () => deps.walledDocumentTexts?.(mindId) ?? [],
    ...(deps.documentText && { readDocumentText: deps.documentText }),
  });
  for (const item of sentences) {
    if (item.walledReason || (item.reason !== null && NO_READING_REASONS.has(item.reason))) {
      continue;
    }
    const hasAny =
      item.says !== null ||
      (item.toCite?.says ?? null) !== null ||
      Boolean(item.parts?.some((part) => part.says !== null));
    if (!hasAny) continue;
    const allowed: (string | null | undefined)[] = [
      item.text,
      item.evidence?.quote,
      item.evidence?.name,
      ...(item.moreEvidence ?? []).flatMap((doc) => [doc.quote, doc.name]),
      ...(item.replaced ?? []).flatMap((doc) => [doc.quote, doc.name]),
      ...(item.parts ?? []).flatMap((part) => [
        part.text,
        part.evidence?.quote,
        part.evidence?.name,
        ...(part.moreEvidence ?? []).flatMap((doc) => [doc.quote, doc.name]),
      ]),
      item.toCite?.evidence?.quote,
      item.toCite?.evidence?.name,
    ];
    const openDocIds = (item.readDocumentIds ?? []).filter(
      (id) => !isWallBlocked(gate.checkId(id)),
    );
    if (item.says !== null && checker.repeatsWalledText(item.says, allowed, openDocIds)) {
      item.says =
        item.result === "contradicted" && item.judgedOn !== null
          ? visibleQuoteFallback(item.evidence?.quote)
          : null;
    }
    if (item.parts) {
      for (const part of item.parts) {
        if (part.says !== null && checker.repeatsWalledText(part.says, allowed, openDocIds)) {
          part.says =
            part.resultKey === "claim.state.contradicted" && part.judgedOn !== null
              ? visibleQuoteFallback(part.evidence?.quote)
              : null;
        }
      }
    }
    if (
      item.toCite &&
      item.toCite.says !== null &&
      checker.repeatsWalledText(item.toCite.says, allowed, openDocIds)
    ) {
      item.toCite.says = null;
    }
  }
}
