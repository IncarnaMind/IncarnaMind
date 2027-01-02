import { INLINE_CODE_MARK } from "../../shared/aiText";
import { emphasisOf, type Look, withoutEmphasisEscapes } from "../answers/markdown";
import { readRemovals } from "../edits/prompt";
import { LEGACY_PICTURE_IN_NOTE, PICTURE_IN_NOTE } from "../exports/markdownPictures";
import { formulaSpanClose } from "../proposals/inlineFormula";
import { hasEmphasis } from "./keptFormatting";

const INLINE_PICTURE_RE = new RegExp(
  String.raw`!\[[^\]\n]*\]\((?:${PICTURE_IN_NOTE}|${LEGACY_PICTURE_IN_NOTE})\)`,
  "g",
);

/**
 * Parses inline emphasis while shielding echoed inline pictures (`![alt](picture-in-note)`) and
 * other inline node labels so `emphasisOf` parses `**bold**` around them instead of returning null.
 */
export function emphasisOfWithInline(
  source: string,
  inlineShowns?: readonly string[],
): { plain: string; looks: Look[] } | null {
  let open = "\uE010";
  while (source.includes(open)) open += "\uE010";
  let close = "\uE011";
  while (source.includes(close)) close += "\uE011";
  const masked: { text: string; isLabel: boolean }[] = [];
  const extras = inlineShowns?.length
    ? [...new Set(inlineShowns)].filter((s) => s !== "").sort((a, b) => b.length - a.length)
    : [];
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const combinedRe =
    extras.length > 0
      ? new RegExp(`${INLINE_PICTURE_RE.source}|${extras.map(escapeRe).join("|")}`, "g")
      : new RegExp(INLINE_PICTURE_RE.source, "g");
  const text = source.replace(combinedRe, (whole) => {
    const id = masked.length;
    INLINE_PICTURE_RE.lastIndex = 0;
    const isPic = INLINE_PICTURE_RE.test(whole);
    masked.push({ text: isPic ? whole : withoutEmphasisEscapes(whole), isLabel: !isPic });
    return `${open}${id}${close}`;
  });
  if (masked.length === 0) return emphasisOf(source);
  const parsed = emphasisOf(text);
  if (!parsed) return null;
  let plain = "";
  const looks: Look[] = [];
  const tokenRe = new RegExp(`${open}(\\d+)${close}`, "g");
  let cursor = 0;
  for (let m = tokenRe.exec(parsed.plain); m !== null; m = tokenRe.exec(parsed.plain)) {
    plain += parsed.plain.slice(cursor, m.index);
    for (let i = cursor; i < m.index; i++) looks.push(parsed.looks[i] ?? {});
    const slot = masked[Number(m[1])];
    const orig = slot?.text ?? "";
    const slotLook = slot?.isLabel ? (parsed.looks[m.index] ?? {}) : {};
    plain += orig;
    for (let i = 0; i < orig.length; i++) looks.push(slotLook);
    cursor = m.index + m[0].length;
  }
  plain += parsed.plain.slice(cursor);
  for (let i = cursor; i < parsed.plain.length; i++) looks.push(parsed.looks[i] ?? {});
  return { plain, looks };
}

const stripJoinerKey = (key: string) => key.replaceAll("\u2060", "");

/** Clears emphasis when `aligned` has identical words to `oldTokens` and no emphasis of its own. */
export function clearEmphasisOnly<
  T extends { key: string; look?: { bold?: true; italic?: true; strike?: true }; node?: unknown },
>(
  oldTokens: readonly {
    key: string;
    attributes?: Record<string, unknown>;
    keep?: true;
    inlineShown?: string;
  }[],
  aligned: readonly T[],
  allow: boolean,
): T[] | null {
  if (!allow) return null;
  const visibleOld = oldTokens.filter((t) => !(t.keep && t.inlineShown === undefined));
  if (!visibleOld.some((t) => hasEmphasis(t.attributes))) return null;
  const oldMeaningful = visibleOld.filter((t) => stripJoinerKey(t.key) !== "");
  const alignedMap = new Map<number, (typeof visibleOld)[number]>();
  let oldIdx = 0;
  for (let i = 0; i < aligned.length; i++) {
    const key = stripJoinerKey(aligned[i]?.key ?? "");
    if (key === "") continue;
    const oldTok = oldMeaningful[oldIdx++];
    if (!oldTok || stripJoinerKey(oldTok.key) !== key) return null;
    alignedMap.set(i, oldTok);
  }
  if (oldIdx !== oldMeaningful.length) return null;
  return aligned.map((t, i) =>
    t.node ||
    (alignedMap.get(i)?.attributes && INLINE_CODE_MARK in (alignedMap.get(i)?.attributes ?? {}))
      ? t
      : { ...t, look: {} },
  );
}

const MARKER = /\[\^(\d+)\]|\[(\d+)\]|\[=(\d+)\]|\$|\n/g;

/**
 * The markers a rewrite reads as, as Edit with AI's reading finds them in each paragraph and
 * each line's plain words: what would become a Citation or footnote, or read as a figure.
 */
export function markersRead(
  text: string,
  formulas: ReadonlySet<string> = new Set(),
  ownDollars = false,
): string[] {
  const said = readRemovals(text, true).text;
  const found = (part: string) => {
    const plain = emphasisOfWithInline(part)?.plain ?? withoutEmphasisEscapes(part);
    const regex = new RegExp(MARKER.source, "g");
    const out: string[] = [];
    for (let match = regex.exec(plain); match !== null; match = regex.exec(plain)) {
      if (match[0] === "$") {
        const at = match.index + 1;
        const close = formulaSpanClose(plain, at, formulas, ownDollars);
        if (close > at) regex.lastIndex = close + 1;
        continue;
      }
      if (match[1] !== undefined) out.push(`[^${match[1]}]`);
      else if (match[2] !== undefined) out.push(`[${match[2]}]`);
      else if (match[3] !== undefined) out.push(`[=${match[3]}]`);
    }
    return out;
  };
  const byParagraph = said.split(/\n[ \t]*\n+/).flatMap(found);
  const byLine = said.split("\n").flatMap(found);
  return byParagraph.length >= byLine.length ? byParagraph : byLine;
}

/** The same markers, each as often. */
export const sameMarkers = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

const LITERAL_MARKER = /\[\^(\d+)\]|\[(\d+)\]|\[=(\d+)\]/g;

/**
 * Counts how many literal `[n]`, `[^n]`, or `[=n]` text occurrences precede each real Citation,
 * footnote, or figure marker in `segments`, so `shownText` turns only the real node into a handle
 * and leaves a User's literal `[1]` untouched.
 */
const emphasisSig = (attrs: Record<string, unknown> | undefined): string =>
  `${attrs?.bold ? "b" : ""}${attrs?.italic ? "i" : ""}${attrs?.strike ? "s" : ""}${attrs?.code ? "c" : ""}`;

export function literalMarkerCountsBefore(
  segments: readonly {
    tokens: readonly {
      key: string;
      text?: string;
      attributes?: Record<string, unknown>;
      node?: { name: string };
    }[];
  }[],
): Map<string, number> {
  const seen = new Map<string, number>();
  const before = new Map<string, number>();
  let buf = "";
  let prevSig = "";
  const flush = () => {
    if (buf === "") return;
    LITERAL_MARKER.lastIndex = 0;
    for (let m = LITERAL_MARKER.exec(buf); m !== null; m = LITERAL_MARKER.exec(buf)) {
      const tag = m[1] !== undefined ? `^${m[1]}` : m[3] !== undefined ? `=${m[3]}` : (m[2] ?? "");
      seen.set(tag, (seen.get(tag) ?? 0) + 1);
    }
    buf = "";
  };
  for (const seg of segments) {
    for (const tok of seg.tokens) {
      if (tok.text !== undefined) {
        const sig = emphasisSig(tok.attributes);
        if (buf !== "" && sig !== prevSig) flush();
        prevSig = sig;
        buf += tok.text;
        continue;
      }
      flush();
      if (tok.key.startsWith("\u0000c")) {
        const tag = tok.key.slice(2);
        before.set(tag, seen.get(tag) ?? 0);
      } else if (tok.key.startsWith("\u0000f")) {
        const tag = `^${tok.key.slice(2)}`;
        before.set(tag, seen.get(tag) ?? 0);
      } else if (tok.key.startsWith("\u0000g")) {
        const tag = `=${tok.key.slice(2)}`;
        before.set(tag, seen.get(tag) ?? 0);
      }
    }
    flush();
  }
  return before;
}

/**
 * Replaces only the real Citation, footnote, and figure markers in `text` (skipping literal User
 * `[1]` / `[^1]` / `[=1]` text that shares the same number), delegating each real node to `replace`.
 */
export function replaceNodeMarkers(
  text: string,
  segments: readonly {
    tokens: readonly {
      key: string;
      text?: string;
      attributes?: Record<string, unknown>;
      node?: { name: string };
    }[];
  }[],
  replace: (
    whole: string,
    footnote: string | undefined,
    citation: string | undefined,
    figure: string | undefined,
  ) => string,
): string {
  const targetAt = literalMarkerCountsBefore(segments);
  const seen = new Map<string, number>();
  return text.replace(LITERAL_MARKER, (whole, footnote, citation, figure) => {
    const tag =
      footnote !== undefined
        ? `^${footnote}`
        : figure !== undefined
          ? `=${figure}`
          : (citation ?? "");
    const idx = seen.get(tag) ?? 0;
    seen.set(tag, idx + 1);
    return targetAt.get(tag) === idx ? replace(whole, footnote, citation, figure) : whole;
  });
}
