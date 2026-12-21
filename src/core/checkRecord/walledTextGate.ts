/**
 * Compares surviving check-record explanations against walled Documents' text when a known read
 * or standing-reach list leaves out a kept-inside Document (#4837). Lazy-loaded once per check
 * record build so Notes without walls pay zero cost; candidate hits check the mark's own evidence
 * Documents first, then other open Documents through the FTS5 index without loading the Library.
 */

import type * as Y from "yjs";
import { checkReachOf, checkReadOf } from "../../shared/checkRead";
import { SIMPLIFIED } from "../../shared/hanVariants";
import { matchable, segmentWords } from "../../shared/words";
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
    evidenceDocumentIds: readonly string[],
    otherOpenDocuments?: ReadonlySet<string>,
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
const CJK_STOP = new Set("的 了 是 在 和 与 及 或 为 之 的 の は が を に で と も へ".split(" "));

const HAN_GLOBAL = /[\u3400-\u9fff]/g;
const HAN_RE = /\p{Script=Han}/u;
const HANGUL_RE = /\p{Script=Hangul}/u;
const KATAKANA_RE = /\p{Script=Katakana}/u;
const DIGIT_RE = /\p{Nd}/u;
const PURE_NUMBER_RE = /^\p{Nd}+(?:[.,]\p{Nd}+)*$/u;
const EXTENSION_RE = /\.[a-z0-9]{1,8}$/i;

function tokenize(text: string): string[] {
  const simplified = matchable(text).replace(HAN_GLOBAL, (char) => SIMPLIFIED.get(char) ?? char);
  return segmentWords(simplified).map((token) => token.replace(/,(?=\d{3}\b)/g, ""));
}

const isContentToken = (token: string): boolean => {
  if (HAN_RE.test(token)) return !CJK_STOP.has(token);
  if (HANGUL_RE.test(token) || KATAKANA_RE.test(token)) return token.length >= 2;
  if (DIGIT_RE.test(token)) return true;
  return token.length >= 3 && !STOPWORDS.has(token);
};

const isWordContentToken = (token: string): boolean =>
  !PURE_NUMBER_RE.test(token) && isContentToken(token);

function addTextShingles(text: string, out: Set<string>): void {
  const tokens = tokenize(text);
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i] as string;
    if (HAN_RE.test(a)) {
      let chars = a.length;
      let end = i;
      while (chars < 4 && end + 1 < tokens.length && HAN_RE.test(tokens[end + 1] as string)) {
        end += 1;
        chars += (tokens[end] as string).length;
      }
      if (chars >= 4) out.add(`c:${tokens.slice(i, end + 1).join(" ")}`);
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
    const shortOk = HAN_RE.test(only) || HANGUL_RE.test(only) || KATAKANA_RE.test(only);
    if (shortOk ? only.length < 2 : !isContentToken(only) || only.length < 5) return null;
  } else if (!tokens.some(isContentToken)) {
    return null;
  }
  return { key: `n:${tokens.join(" ")}`, wordCount: tokens.length };
}

function addNameSpans(text: string, maxWords: number, out: Set<string>): void {
  if (maxWords <= 0) return;
  const tokens = tokenize(text);
  for (let i = 0; i < tokens.length; i++) {
    let span = tokens[i] as string;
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
  anyDocumentHoldsPhrase?: (phrase: string, candidateIds: ReadonlySet<string>) => boolean;
}): WalledTextChecker {
  let loaded = false;
  let walledShingles: Set<string> | null = null;
  let maxNameWords = 0;
  const openCache = new Map<string, Set<string>>();
  const phraseCache = new WeakMap<ReadonlySet<string>, Map<string, boolean>>();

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

  const heldInOtherOpen = (shingle: string, otherOpen: ReadonlySet<string>): boolean => {
    if (otherOpen.size === 0) return false;
    if (deps.anyDocumentHoldsPhrase) {
      let byShingle = phraseCache.get(otherOpen);
      if (!byShingle) {
        byShingle = new Map();
        phraseCache.set(otherOpen, byShingle);
      }
      const cached = byShingle.get(shingle);
      if (cached !== undefined) return cached;
      const found = deps.anyDocumentHoldsPhrase(shingle.slice(2), otherOpen);
      byShingle.set(shingle, found);
      return found;
    }
    if (!deps.readDocumentText) return false;
    for (const id of otherOpen) {
      if (openShinglesFor(id).has(shingle)) return true;
    }
    return false;
  };

  return {
    repeatsWalledText(explanation, allowedTexts, evidenceDocumentIds, otherOpenDocuments) {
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
      let remaining = hits.filter((shingle) => !allowed.has(shingle));
      if (remaining.length === 0) return false;
      if (deps.readDocumentText && evidenceDocumentIds.length > 0) {
        remaining = remaining.filter(
          (shingle) => !evidenceDocumentIds.some((id) => openShinglesFor(id).has(shingle)),
        );
        if (remaining.length === 0) return false;
      }
      if (otherOpenDocuments && otherOpenDocuments.size > 0) {
        return remaining.some((shingle) => !heldInOtherOpen(shingle, otherOpenDocuments));
      }
      return true;
    },
  };
}

function ownEvidenceIds(item: SentenceItem, gate: WallGate): string[] {
  const ids = new Set<string>();
  const add = (id: string | null | undefined) => {
    if (id && !isWallBlocked(gate.checkId(id))) ids.add(id);
  };
  add(item.judgedOn?.documentId);
  for (const part of item.parts ?? []) add(part.judgedOn?.documentId);
  add(item.toCite?.judgedOn?.documentId);
  return [...ids];
}

const hasSurvivingExplanation = (item: SentenceItem): boolean =>
  !(item.walledReason || (item.reason !== null && NO_READING_REASONS.has(item.reason))) &&
  (item.says !== null ||
    (item.toCite?.says ?? null) !== null ||
    Boolean(item.parts?.some((part) => part.says !== null)));

/**
 * Post-passes `sentences` when `gate.hasWall` is true, withholding any surviving explanation that
 * repeats a walled Document's words even when the mark's known read or standing-reach list omitted
 * that Document (#4837).
 */
export function applyWalledTextGate(
  sentences: readonly SentenceItem[],
  gate: WallGate,
  mindId: string,
  doc: Y.Doc | null | undefined,
  deps: {
    walledDocumentTexts?: (mindId: string) => readonly WalledDocumentText[];
    documentText?: (documentId: string) => WalledDocumentText | null;
    anyDocumentHoldsPhrase?: (phrase: string, candidateIds: ReadonlySet<string>) => boolean;
  },
): void {
  if (!gate.hasWall || !deps.walledDocumentTexts || !sentences.some(hasSurvivingExplanation))
    return;
  const walledDocs = deps.walledDocumentTexts(mindId);
  if (walledDocs.length === 0) return;
  const checker = createWalledTextChecker({
    walledDocuments: () => walledDocs,
    ...(deps.documentText && { readDocumentText: deps.documentText }),
    ...(deps.anyDocumentHoldsPhrase && { anyDocumentHoldsPhrase: deps.anyDocumentHoldsPhrase }),
  });
  const requestOpenCache = new Map<string, ReadonlySet<string>>();
  const openForRequest = (request: string | undefined): ReadonlySet<string> | undefined => {
    if (!doc || !request) return undefined;
    const hit = requestOpenCache.get(request);
    if (hit) return hit;
    const raw = checkReadOf(doc, request) ?? checkReachOf(doc, request);
    const set = new Set<string>();
    for (const id of raw ?? []) if (!isWallBlocked(gate.checkId(id))) set.add(id);
    requestOpenCache.set(request, set);
    return set;
  };
  for (const item of sentences) {
    if (!hasSurvivingExplanation(item)) continue;
    const allowed: (string | null | undefined)[] = [
      item.text,
      item.evidence?.quote,
      item.evidence?.name,
      ...(item.moreEvidence ?? []).flatMap((d) => [d.quote, d.name]),
      ...(item.replaced ?? []).flatMap((d) => [d.quote, d.name]),
      ...(item.parts ?? []).flatMap((p) => [
        p.text,
        p.evidence?.quote,
        p.evidence?.name,
        ...(p.moreEvidence ?? []).flatMap((d) => [d.quote, d.name]),
      ]),
      item.toCite?.evidence?.quote,
      item.toCite?.evidence?.name,
    ];
    const evidenceIds = ownEvidenceIds(item, gate);
    const reqOpen = openForRequest(item.request);
    const extraOpen = (item.readDocumentIds ?? []).filter(
      (id) => !evidenceIds.includes(id) && !reqOpen?.has(id) && !isWallBlocked(gate.checkId(id)),
    );
    const tier1 = extraOpen.length <= 8 ? [...evidenceIds, ...extraOpen] : evidenceIds;
    const tier2 =
      extraOpen.length > 8
        ? new Set([...(reqOpen ?? []), ...extraOpen])
        : reqOpen?.size
          ? reqOpen
          : undefined;
    if (item.says !== null && checker.repeatsWalledText(item.says, allowed, tier1, tier2)) {
      item.says =
        item.result === "contradicted" && item.judgedOn !== null
          ? visibleQuoteFallback(item.evidence?.quote)
          : null;
    }
    for (const part of item.parts ?? []) {
      if (part.says !== null && checker.repeatsWalledText(part.says, allowed, tier1, tier2)) {
        part.says =
          part.resultKey === "claim.state.contradicted" && part.judgedOn !== null
            ? visibleQuoteFallback(part.evidence?.quote)
            : null;
      }
    }
    if (item.toCite?.says && checker.repeatsWalledText(item.toCite.says, allowed, tier1, tier2))
      item.toCite.says = null;
  }
}
