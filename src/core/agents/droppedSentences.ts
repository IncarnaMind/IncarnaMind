import type { MessageKey, MessageParams } from "../../shared/i18n";
import { unescapeTableCell } from "../../shared/markdownTables";
import { comparableSentence, hasWords, sentenceSpans, wordsAt } from "../../shared/sentences";
import { inDifferentLanguages } from "../documents/textLanguage";
import { LEGACY_PICTURE_IN_NOTE, PICTURE_IN_NOTE } from "../exports/markdownPictures";
import { plainWordsOf } from "../proposals/diff";
import { inlineFormulaClose } from "../proposals/inlineFormula";
import { paragraphStretches, plainWords } from "./access/changeParse";
import { clip } from "./access/text";
import type { SelectedInBlock } from "./askedChecks";
import { findDroppedPieces, type OutputSentence } from "./droppedSentenceMatch";
import type { NamedChange, NamedNote } from "./proposals";

const MAX_DROPPED_QUOTE = 120;

export interface DroppedSentences {
  readonly kind: "selection" | "rewrite";
  readonly quote: string;
  readonly more: number;
  readonly paragraphs: readonly string[];
}

function tableParagraphIndices(note: NamedNote): Set<number> {
  const inTable = new Set<number>();
  for (const table of note.tables.values()) {
    for (const row of table.rows) {
      for (const cell of row.cells) {
        for (const index of cell.at) inTable.add(index);
      }
    }
  }
  return inTable;
}

function sentencePieces(part: string): { raw: string; display: string }[] {
  const trimmed = part.replace(/\s+/gu, " ").trim();
  if (trimmed === "") return [];
  const pieces: { raw: string; display: string }[] = [];
  for (const span of sentenceSpans(trimmed)) {
    const raw = wordsAt(trimmed, span).trim();
    const display = comparableSentence(raw);
    if (hasWords(display)) pieces.push({ raw, display });
  }
  return pieces;
}

const INLINE_PIC_RE = new RegExp(
  String.raw`!\[[^\]\n]*\]\((?:${PICTURE_IN_NOTE}|${LEGACY_PICTURE_IN_NOTE})\)`,
  "g",
);

function stripInlineFormulas(text: string): string {
  if (!text.includes("$")) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "$" && text[i - 1] !== "\\") {
      const close = inlineFormulaClose(text, i + 1, new Set(), true);
      if (close > i + 1) {
        out += " ";
        i = close + 1;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

const stripInlineArtifacts = (text: string) =>
  stripInlineFormulas(text.replace(INLINE_PIC_RE, " "));

function plainChangeText(
  change: Exclude<NamedChange, { kind: "remove" }>,
  inTable: ReadonlySet<number>,
): string {
  const raw =
    change.kind === "rewrite" && inTable.has(change.at)
      ? unescapeTableCell(change.text)
      : change.text;
  return plainWords(stripInlineArtifacts(raw));
}

function resultOf(
  kind: DroppedSentences["kind"],
  missing: readonly string[],
  paragraphs: readonly string[],
): DroppedSentences | null {
  const first = missing[0];
  if (first === undefined || paragraphs.length === 0) return null;
  return { kind, quote: clip(first, MAX_DROPPED_QUOTE), more: missing.length - 1, paragraphs };
}

function sentencesFromChange(
  change: Exclude<NamedChange, { kind: "remove" }>,
  inTable: ReadonlySet<number>,
): OutputSentence[] {
  const ownerAt = change.kind === "rewrite" ? change.at : change.after;
  const parts =
    change.kind === "add"
      ? change.text.split(/\n+/).map((part) => comparableSentence(plainWords(part)))
      : [comparableSentence(plainChangeText(change, inTable))];
  const out: OutputSentence[] = [];
  for (const part of parts) {
    for (const piece of sentencePieces(part)) {
      const words = plainWordsOf(piece.display);
      if (words.length > 0) out.push({ ownerAt, words, used: words.map(() => false) });
    }
  }
  return out;
}

/**
 * Sentences of non-left-out paragraphs that a `propose_changes` call took out:
 * - When `selection` is given (waiting change beyond a selection): unselected sentences of
 *   selected paragraphs that are no longer verbatim in the proposed text (`kind: "selection"`).
 * - Otherwise (or when nothing outside the selection was dropped): sentences of `kind: "rewrite"`
 *   paragraphs with no matching run of words left in any single output sentence of the same call,
 *   skipping paragraphs sent in another language (`kind: "rewrite"`).
 */
export function droppedSentences(
  placed: readonly NamedChange[],
  note: NamedNote,
  selection?: readonly SelectedInBlock[] | null,
): DroppedSentences | null {
  const inTable = tableParagraphIndices(note);

  if (selection && selection.length > 0) {
    const selected = new Map(selection.map((each) => [each.blockId, each]));
    const missing: string[] = [];
    const paragraphs: string[] = [];
    for (const change of placed) {
      if (change.kind === "add") continue;
      const paragraph = note.paragraphs[change.at];
      const kept = paragraph && selected.get(paragraph.blockId);
      if (!paragraph || !kept || paragraph.leftOut || paragraph.chosen) continue;
      const before = kept.before.replace(/\s+/gu, " ").trimStart();
      const after = kept.after.replace(/\s+/gu, " ").trimEnd();
      if (before.trim() === "" && after.trim() === "") continue;
      const was = plainWords(paragraph.text);
      if (!was.startsWith(before) || !was.endsWith(after)) continue;
      const now = change.kind === "remove" ? "" : plainChangeText(change, inTable);
      const pieces = [...sentencePieces(before), ...sentencePieces(after)];
      if (pieces.length === 0) continue;
      let cursor = 0;
      let missedHere = false;
      for (const piece of pieces) {
        const at = now.indexOf(piece.raw, cursor);
        if (at === -1) {
          missing.push(piece.display);
          missedHere = true;
        } else {
          cursor = at + piece.raw.length;
        }
      }
      if (missedHere && !paragraphs.includes(paragraph.name)) paragraphs.push(paragraph.name);
    }
    const fromSelection = resultOf("selection", missing, paragraphs);
    if (fromSelection) return fromSelection;
  }

  const outputSentences: OutputSentence[] = [];
  const addedAfterCounts = new Map<number, number>();
  for (const change of placed) {
    if (change.kind === "remove") continue;
    const built = sentencesFromChange(change, inTable);
    outputSentences.push(...built);
    if (change.kind === "add" && change.after !== null) {
      addedAfterCounts.set(change.after, (addedAfterCounts.get(change.after) ?? 0) + built.length);
    }
  }

  const missing: string[] = [];
  const paragraphs: string[] = [];
  for (const change of placed) {
    if (change.kind !== "rewrite") continue;
    const paragraph = note.paragraphs[change.at];
    if (
      !paragraph ||
      paragraph.leftOut ||
      paragraph.chosen ||
      paragraph.visual ||
      paragraph.whole ||
      paragraph.table
    ) {
      continue;
    }
    const was = comparableSentence(plainWords(stripInlineArtifacts(paragraph.text)));
    const now = comparableSentence(plainChangeText(change, inTable));
    if (was === "") continue;
    const pieces = sentencePieces(was);
    const inPlaceCount = sentencePieces(now).length + (addedAfterCounts.get(change.at) ?? 0);
    // Rewording into the same or more sentences (including splits right after) dropped no sentence.
    if (inPlaceCount >= pieces.length) continue;

    const missed = findDroppedPieces(
      pieces,
      outputSentences,
      change.at,
      inDifferentLanguages(was, now),
    );
    if (missed.length > 0) {
      missing.push(...missed);
      if (!paragraphs.includes(paragraph.name)) paragraphs.push(paragraph.name);
    }
  }
  return resultOf("rewrite", missing, paragraphs);
}

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** Formats a dropped-sentence notice for `propose_changes.removed` when a rewrite dropped sentences. */
export function formatDroppedSentences(
  dropped: DroppedSentences | null | undefined,
  t: Translate,
): string | undefined {
  if (dropped?.kind !== "rewrite") return undefined;
  const paragraph = paragraphStretches(dropped.paragraphs, t).text;
  if (dropped.more === 0) {
    return t("agents.propose.droppedSentence", { quote: dropped.quote, paragraph });
  }
  if (dropped.more === 1) {
    return t("agents.propose.droppedSentence.one", { quote: dropped.quote, paragraph });
  }
  return t("agents.propose.droppedSentence.other", {
    quote: dropped.quote,
    count: dropped.more,
    paragraph,
  });
}

/** Formats the `why` field of a `propose_changes` result. */
export function formatProposeWhy(
  held: boolean,
  holds: "most" | "window" | null | undefined,
  earlier: number,
  hasFront: boolean,
  askedHere: boolean,
  revises: boolean,
  dropped: DroppedSentences | null | undefined,
  t: Translate,
): { why?: string } {
  if (revises) return { why: t("agents.propose.revisesWaiting") };
  if (!held && hasFront && !askedHere) {
    if (dropped?.kind === "selection") {
      const paragraph = paragraphStretches(dropped.paragraphs, t).text;
      if (dropped.more === 0) {
        return {
          why: t("agents.propose.droppedOutsideSelection", { quote: dropped.quote, paragraph }),
        };
      }
      if (dropped.more === 1) {
        return {
          why: t("agents.propose.droppedOutsideSelection.one", {
            quote: dropped.quote,
            paragraph,
          }),
        };
      }
      return {
        why: t("agents.propose.droppedOutsideSelection.other", {
          quote: dropped.quote,
          count: dropped.more,
          paragraph,
        }),
      };
    }
    return { why: t("agents.propose.outsideSelection") };
  }
  if (holds === "window") {
    return {
      why: t(earlier > 0 ? "agents.propose.windowGoneWithEarlier" : "agents.propose.windowGone"),
    };
  }
  if (held || holds === "most") {
    return {
      why: t(
        earlier > 0 ? "agents.propose.heldMostTextWithEarlier" : "agents.propose.heldMostText",
      ),
    };
  }
  return {};
}
