import type { MessageKey, MessageParams } from "../../shared/i18n";
import { unescapeTableCell } from "../../shared/markdownTables";
import { comparableSentence, hasWords, sentenceSpans, wordsAt } from "../../shared/sentences";
import { paragraphStretches, plainWords } from "./access/changeParse";
import { clip } from "./access/text";
import type { SelectedInBlock } from "./askedChecks";
import type { NamedChange, NamedNote } from "./proposals";

const MAX_DROPPED_QUOTE = 120;

export interface DroppedOutsideSelection {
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

function unselectedPieces(part: string): { raw: string; display: string }[] {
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

/**
 * Unselected sentences of selected (non-left-out) paragraphs that are no longer verbatim in the
 * proposed text, compared on the same `plainWords` text as `insideSelection`.
 */
export function droppedOutsideSelection(
  placed: readonly NamedChange[],
  note: NamedNote,
  selection: readonly SelectedInBlock[] | null | undefined,
): DroppedOutsideSelection | null {
  if (!selection || selection.length === 0) return null;
  const selected = new Map(selection.map((each) => [each.blockId, each]));
  const inTable = tableParagraphIndices(note);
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
    const now =
      change.kind === "remove"
        ? ""
        : plainWords(inTable.has(change.at) ? unescapeTableCell(change.text) : change.text);
    const pieces = [...unselectedPieces(before), ...unselectedPieces(after)];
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

  const first = missing[0];
  if (first === undefined || paragraphs.length === 0) return null;
  return {
    quote: clip(first, MAX_DROPPED_QUOTE),
    more: missing.length - 1,
    paragraphs,
  };
}

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** Formats the `why` field of a `propose_changes` result. */
export function formatProposeWhy(
  held: boolean,
  holds: "most" | "window" | null | undefined,
  earlier: number,
  hasFront: boolean,
  askedHere: boolean,
  revises: boolean,
  dropped: DroppedOutsideSelection | null | undefined,
  t: Translate,
): { why?: string } {
  if (revises) return { why: t("agents.propose.revisesWaiting") };
  if (!held && hasFront && !askedHere) {
    if (dropped) {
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
