import type * as Y from "yjs";
import type { MessageKey } from "../../../shared/i18n/types";
import { unescapeTableCell } from "../../../shared/markdownTables";
import { plainText } from "../../../shared/plainText";
import {
  addsOnly,
  type ChangeKind,
  changeKinds,
  countChanged,
  NODE_CHARACTER,
} from "../../../shared/proposals";
import type { ChangeNotKept } from "../../answers/checks/judgedOutside";
import { unescapeNames, unescapeOpening } from "../../edits/prompt";
import { isRecord } from "../../errors";
import type { Language } from "../../language";
import { readBlockMarker } from "../../proposals/blockKinds";
import { callMarkupIn } from "../../tools/callMarkup";
import type { SelectedInBlock } from "../askedChecks";
import { CITATION_TOKEN } from "../citations";
import type { TakenOut } from "../movedNames";
import { type AskedChange, PARAGRAPH_NAME, type Say } from "../noteWritePlace";
import { InvalidNoteWrite, invalidNoteWrite } from "../noteWriteRefusal";
import { inlinePictureChars } from "../pictures";
import { HANDLE, type NamedChange, type NamedNote, tableChangesIn } from "../proposals";
import type { OwnProposals } from "../reviseProposal";
import { MAX_CHANGE_CHARS, MAX_CHANGES } from "./constants";
import type { ChangeCounts } from "./noteTypes";
import { clip } from "./text";

/** The line `next` gives for each reason a change wasn't kept, in this order. */
export const NOT_KEPT_LINES: readonly (readonly [ChangeNotKept, MessageKey])[] = [
  ["takes-none", "agents.check.changeTakesNone"],
  ["same", "agents.check.changeSame"],
  ["not-once", "agents.check.changeNotOnce"],
  ["not-one-cell", "agents.result.changeNotOneCell"],
  ["box", "agents.result.changeBox"],
  ["citation", "agents.check.changeCitation"],
  ["line-break", "agents.check.changeLineBreak"],
  ["object", "agents.check.changeObject"],
  ["too-long", "agents.check.changeTooLong"],
];

export const rowsSaid = (rows: number, t: Say) =>
  t(rows === 1 ? "agents.mind.rows.one" : "agents.mind.rows.other", { rows });

const MAX_NAME_STRETCHES = 5;

/** Names as stretches of names in a row, "¶4 to ¶9, ¶12", then how many paragraphs more. */
export function paragraphStretches(
  names: readonly string[],
  t: Say,
): { text: string; shown: string[] } {
  const stretches: { from: string; to: string; names: string[] }[] = [];
  for (const name of names) {
    const last = stretches.at(-1);
    if (last && Number(name.slice(1)) === Number(last.to.slice(1)) + 1) {
      last.to = name;
      last.names.push(name);
    } else stretches.push({ from: name, to: name, names: [name] });
  }
  const listed = stretches.slice(0, MAX_NAME_STRETCHES);
  const said = listed.map(({ from, to }) =>
    from === to ? from : t("agents.propose.namesFromTo", { from, to }),
  );
  const shown = listed.flatMap((each) => each.names);
  const more = names.length - shown.length;
  if (more > 0) said.push(t("agents.propose.namesMore", { count: more }));
  return { text: said.join(t("agents.propose.namesJoin")), shown };
}

/**
 * What a call took out beyond the names it gave, so an answer of "applied" hides none of it; of a
 * call whose changes wait for the User, what it takes out once the User applies them.
 */
export function takenOutLine(taken: TakenOut, waits: boolean, t: Say): string | null {
  const lines = taken.tables.map(({ name, rows }) =>
    t(waits ? "agents.propose.tableTakenOutWaits" : "agents.propose.tableTakenOut", {
      name,
      rows: rowsSaid(rows, t),
    }),
  );
  if (taken.names.length > 0) {
    const one = taken.names.length === 1;
    lines.push(
      t(
        waits
          ? one
            ? "agents.propose.alsoTakesOutWaits.one"
            : "agents.propose.alsoTakesOutWaits.other"
          : one
            ? "agents.propose.alsoTookOut.one"
            : "agents.propose.alsoTookOut.other",
        { count: taken.names.length, names: paragraphStretches(taken.names, t).text },
      ),
    );
  }
  return lines.length === 0 ? null : lines.join(" ");
}

/** Reasons a change wasn't kept that ask the agent to re-report that sentence (#3973). */
export const ACTIONABLE_CHANGE_NOT_KEPT: ReadonlySet<ChangeNotKept> = new Set([
  "not-once",
  "not-one-cell",
  "citation",
  "line-break",
  "object",
  "too-long",
]);

/**
 * The line `next` gives for results to explain again in the language of the text checked: a
 * Note's, or a reply's own, as a reply's check marks the reply (#3886).
 */
export const EXPLAIN_IN_LINES: Readonly<
  Record<"note" | "reply", Readonly<Record<Language, MessageKey>>>
> = {
  note: { "zh-CN": "agents.check.explainInChinese", en: "agents.check.explainInEnglish" },
  reply: {
    "zh-CN": "agents.check.replyExplainInChinese",
    en: "agents.check.replyExplainInEnglish",
  },
};

/** What a result sent back for another reason also says of its explanation (#5036). */
export const EXPLAIN_TOO: Readonly<Record<Language, MessageKey>> = {
  "zh-CN": "agents.check.explainInChineseToo",
  en: "agents.check.explainInEnglishToo",
};

/** A change's text: non-empty words without call markup, returning trimmed text and counted chars. */
function changeText(value: unknown, name: string, t: Say): { text: string; chars: number } {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidNoteWrite(t, "empty-text", "agents.propose.text", { name });
  }
  refuseCallMarkup(value, "text", t);
  return { text: value.trim(), chars: value.length - inlinePictureChars(value) };
}

/** Text that holds the call's own markup is a malformed call's, never words for the Note (#3476). */
export function refuseCallMarkup(value: string, argument: string, t: Say): void {
  const markup = callMarkupIn(value, argument);
  if (markup !== null) {
    throw invalidNoteWrite(t, "markup", "agents.problem.callMarkup", { argument, markup });
  }
}

export function parseChanges(
  value: unknown,
  t: Say,
  lastName?: () => string | null,
): AskedChange[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CHANGES) {
    throw invalidNoteWrite(t, "change-count", "agents.propose.list", { max: MAX_CHANGES });
  }
  let totalChars = 0;
  return value.map((entry): AskedChange => {
    const change = isRecord(entry) ? entry : {};
    const name = typeof change.paragraph === "string" ? change.paragraph.trim() : "";
    const read = PARAGRAPH_NAME.exec(name);
    if (!read) {
      const last = lastName?.() ?? null;
      throw new InvalidNoteWrite(
        last !== null
          ? t("agents.propose.name.last", { name: clip(name, 20), last })
          : t("agents.propose.name", { name: clip(name, 20) }),
        "paragraph",
      );
    }
    const n = read[1] === undefined ? null : Number(read[1]);
    if (change.remove !== undefined && typeof change.remove !== "boolean") {
      throw invalidNoteWrite(t, "paragraph", "agents.propose.removeChoice");
    }
    if (change.remove === true) {
      if (n === null || read[2] === "+" || change.text !== undefined) {
        throw invalidNoteWrite(t, "paragraph", "agents.propose.removeOnly", { name });
      }
      return { kind: "remove", name, n };
    }
    const { text: written, chars } = changeText(change.text, name, t);
    totalChars += chars;
    if (totalChars > MAX_CHANGE_CHARS) {
      throw invalidNoteWrite(t, "too-long", "agents.propose.textTooLong", {
        max: MAX_CHANGE_CHARS,
      });
    }
    const isEnd = read[3] === "end";
    if (isEnd) return { kind: "add", name, n: null, end: true, text: written };
    if (n === null || read[2] === "+") return { kind: "add", name, n, text: written };
    return { kind: "rewrite", name, n, text: written };
  });
}

/** The marker of a checklist item with its box, which is no words of it; null for any other text. */
const boxOf = (markdown: string) => {
  const marker = readBlockMarker(markdown);
  return marker?.kind === "task" || marker?.kind === "task:done" ? marker : null;
};

/**
 * A paragraph's words as plain text, as the window reads a Block for a selection
 * (src/renderer/src/noteAskSelection.ts): no Markdown, a line break as a space, and each Citation
 * or footnote as one mark, so a change that drops one is a change there.
 */
const plainWords = (markdown: string) =>
  plainText(
    unescapeNames(unescapeOpening(markdown.slice(boxOf(markdown)?.length ?? 0)))
      .replace(/\\\n/g, "\n")
      .replace(CITATION_TOKEN, NODE_CHARACTER)
      .replace(HANDLE, NODE_CHARACTER),
  ).replace(/\s+/g, " ");

/**
 * Whether every change stays inside the words the User selected (ADR-0034): each one rewrites a
 * paragraph the selection is in and leaves its words outside the selection as they were, as plain
 * text, so bold or shorter is inside. The spacing right next to the selection may change with it:
 * a figure written out in Chinese characters drops the spaces around it. A new paragraph, a
 * removed one not selected whole, or words read differently from the window's (`before` and
 * `after` not found where they were) is not.
 */
function insideSelection(
  placed: readonly NamedChange[],
  note: NamedNote,
  selection: readonly SelectedInBlock[],
): boolean {
  const selected = new Map(selection.map((each) => [each.blockId, each]));
  const inTable = new Set<number>();
  for (const table of note.tables.values()) {
    for (const row of table.rows) {
      for (const cell of row.cells) {
        for (const index of cell.at) inTable.add(index);
      }
    }
  }
  return placed.every((change) => {
    if (change.kind === "add") return false;
    const paragraph = note.paragraphs[change.at];
    const kept = paragraph && selected.get(paragraph.blockId);
    if (!paragraph || !kept) return false;
    // Of a paragraph the User left out, only the words they selected are read and replaced.
    const around = paragraph.chosen ? { before: "", after: "" } : kept;
    const before = around.before.replace(/\s+/g, " ").trimStart();
    const after = around.after.replace(/\s+/g, " ").trimEnd();
    const was = plainWords(paragraph.text);
    if (!was.startsWith(before) || !was.endsWith(after)) return false;
    if (change.kind === "remove") return before === "" && after === "";
    const box = boxOf(change.text);
    if (box && box.kind !== boxOf(paragraph.text)?.kind) return false;
    const now = plainWords(inTable.has(change.at) ? unescapeTableCell(change.text) : change.text);
    const words = { before: before.trimEnd(), after: after.trimStart() };
    return (
      now.length >= words.before.length + words.after.length &&
      now.startsWith(words.before) &&
      now.endsWith(words.after)
    );
  });
}

/** Whether a conversation-originated change applies straight in under the active front selection. */
export function askedChangeApplies(
  front: { selection: readonly SelectedInBlock[] | null } | null,
  placed: readonly NamedChange[],
  note: NamedNote,
  blocks?: Y.XmlFragment,
  own?: OwnProposals,
): boolean {
  if (front === null) return false;
  if (front.selection === null) return true;
  let effective = placed;
  if (blocks !== undefined && note.tables.size > 0) {
    try {
      const tabled = tableChangesIn(blocks, note, placed, own);
      if (tabled.tables.length > 0 || tabled.changes.length === 0) return false;
      effective = tabled.changes;
    } catch {
      return false;
    }
  }
  return insideSelection(effective, note, front.selection);
}

const NONE_COUNTED: ChangeCounts = {
  changed: 0,
  added: 0,
  removed: 0,
  tables: 0,
  tablesRemoved: 0,
};

/** Every non-table paragraph/heading change removes whole Blocks and adds or edits none. */
function removesOnlyParagraphs(kinds: readonly ChangeKind[]): boolean {
  let removed = false;
  for (const kind of kinds) {
    if (kind === "table-added" || kind === "table-removed" || kind === "kept") continue;
    if (kind === "removed" || kind === "title-removed") removed = true;
    else return false;
  }
  return removed;
}

/** A change's paragraphs and tables as the line and Note card count them. */
export function countsOf(kinds: readonly ChangeKind[]): ChangeCounts {
  const total = countChanged(kinds);
  const added = addsOnly(kinds) ? total : 0;
  const tablesAdded = kinds.filter((kind) => kind === "table-added").length;
  const tablesRemoved = kinds.filter((kind) => kind === "table-removed").length;
  return {
    changed: added > 0 ? 0 : total,
    added,
    removed: removesOnlyParagraphs(kinds) ? total : 0,
    tables: tablesAdded + tablesRemoved,
    tablesRemoved,
  };
}

/** What the changes of these requests in a Note count, each as it counts alone (`countsOf`). */
export function countedBy(blocks: Y.XmlFragment, requests: Iterable<string>): ChangeCounts {
  const total = { ...NONE_COUNTED };
  for (const request of requests) {
    const each = countsOf(changeKinds(blocks, (ref) => ref.request === request));
    total.changed += each.changed;
    total.added += each.added;
    total.removed += each.removed;
    total.tables += each.tables;
    total.tablesRemoved += each.tablesRemoved;
  }
  return total;
}

export function countsMoved(before: ChangeCounts, after: ChangeCounts): ChangeCounts {
  return {
    changed: after.changed - before.changed,
    added: after.added - before.added,
    removed: after.removed - before.removed,
    tables: after.tables - before.tables,
    tablesRemoved: after.tablesRemoved - before.tablesRemoved,
  };
}

export function countsByRequest(pending: readonly { request: string }[]) {
  const counts = new Map<string, number>();
  for (const each of pending) counts.set(each.request, (counts.get(each.request) ?? 0) + 1);
  return [...counts.entries()].map(([request, count]) => ({ request, count }));
}
