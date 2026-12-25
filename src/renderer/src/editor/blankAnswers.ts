/**
 * The questions of a form that nobody has answered (#5137): a fact beside a check's results, which
 * counts in none of them. A table asks down a column with its answers beside it; lines ask one by
 * one with their answers under them. Anything most of whose questions aren't answered is no form
 * being filled in, as a list of open questions isn't.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { BLOCK_ID_ATTRIBUTE, WORD_ATOM_NODE, WORD_BLOCK_NODE } from "../../../core/api";
import type { SourceGrid } from "../../../shared/charts";
import { formColumns, isQuestion } from "../../../shared/formTable";
import type { BlankAnswer } from "../../../shared/noteHealth";
import { INLINE_NODE } from "../../../shared/sentences";
import { unreadKindOf } from "../../../shared/unreadKinds";
import { changeOf } from "../../../shared/wordChanges";
import { readWordAtom, showsPrompt, wordAtomText, wordBoxSign } from "../../../shared/wordFiles";
import { gridOf } from "./tableGrids";

/** What a node says to its reader: a box as its sign, a field nobody filled in as nothing. */
function wordsOf(node: ProseMirrorNode): string {
  if (changeOf(node) === "removed") return "";
  if (node.isText) return node.text ?? "";
  if (node.type.name === WORD_ATOM_NODE || node.type.name === WORD_BLOCK_NODE) {
    const atom = readWordAtom(node.attrs);
    if (showsPrompt(atom)) return "";
    const words = wordBoxSign(node.attrs) ?? wordAtomText(atom);
    const unread = unreadKindOf(node.type.name, node.attrs);
    return words || (unread && unread !== "hiddenText" ? INLINE_NODE : "");
  }
  if (node.type.name === "hardBreak") return "\n";
  if (node.isLeaf) return node.isTextblock ? "" : INLINE_NODE;
  return node.children.map(wordsOf).join(node.inlineContent ? "" : "\n");
}

const TICKED = /[☑☒■✓✔]/u;
const TO_TICK = /[☐□]/u;
const CHOOSE =
  /^\W*(?:please\s+)?(?:select|choose)(?:\s+(?:one|an?\s+\w+))?\W*$|^\P{L}*请选择\P{L}*$/iu;

const isBlankLine = (line: string): boolean =>
  /^[\s_＿]*$/u.test(line) ||
  TO_TICK.test(line) ||
  CHOOSE.test(line) ||
  showsPrompt({ kind: "control", label: "", text: line, source: null, hash: null, info: null });

/** Whether nothing is answered in these words: no words, a prompt, or boxes with none ticked. */
const isBlank = (words: string): boolean =>
  !TICKED.test(words) && words.split("\n").every(isBlankLine);

/** A request with no question mark: "If no, say why", 如否，请说明原因. */
const REQUEST =
  /^\W*(?:if|please|give|state|describe|list|provide|explain|specify|attach|confirm|say)\b|^[\P{L}]*(?:如|若|请)/iu;

const asksIn = (text: string): boolean =>
  /[?？]|[:：]\s*$/u.test(text) || REQUEST.test(text.trim());

interface CellPlace {
  at: number;
  node: ProseMirrorNode;
}

/** The cell in each slot of the grid that a cell starts in. */
function cellsOn(table: ProseMirrorNode, grid: SourceGrid): (CellPlace | undefined)[][] {
  return grid.map((slots, rowAt) => {
    const row = rowAt < table.childCount ? table.child(rowAt) : null;
    if (!row) return [];
    let at = 2 + table.children.slice(0, rowAt).reduce((size, each) => size + each.nodeSize, 0);
    let next = 0;
    return slots.map((slot) => {
      if (!slot || slot.continued || next >= row.childCount) return undefined;
      const node = row.child(next++);
      const place = { at, node };
      at += node.nodeSize;
      return place;
    });
  });
}

interface Asked extends BlankAnswer {
  blank: boolean;
}

const blockIdOf = (node: ProseMirrorNode): string => {
  const id: unknown = (node.isTextblock ? node : node.firstChild)?.attrs[BLOCK_ID_ATTRIBUTE];
  return typeof id === "string" ? id : "";
};

const onlyBlank = (asked: readonly Asked[]): BlankAnswer[] => {
  const blank = asked.filter((each) => each.blank);
  return blank.length * 2 < asked.length
    ? blank.map(({ at, words, blockId }) => ({ at, words, blockId }))
    : [];
};

function blankInTable(table: ProseMirrorNode): BlankAnswer[] {
  const grid = gridOf(table);
  const { questions, numbers } = formColumns(grid);
  if (questions.size === 0) return [];
  const cells = cellsOn(table, grid);
  const columns = [...questions].sort((a, b) => a - b);
  const asked = columns.flatMap((column, index) => {
    const end = columns[index + 1] ?? grid[0]?.length ?? 0;
    const numbered = numbers.size > 0 ? Math.max(...numbers) : -1;
    const numberOf = (row: number) =>
      (grid[row]?.[numbered]?.text ?? "").trim().replace(/[.、)）]$/u, "");
    return grid.flatMap((slots, row): Asked[] => {
      const question = slots[column];
      const asking = cells[row]?.[column];
      const answer = cells[row]?.[column + 1];
      if (!question || question.header || !asking || !answer) return [];
      if (question.text.trim() === "") return [];
      const number = numberOf(row);
      // A section's own row is numbered 2 above 2.1, or has no number.
      const isItem = number !== "" && !numberOf(row + 1).startsWith(`${number}.`);
      if (!asksIn(question.text) && !isItem) return [];
      const blank = slots.slice(column + 1, end).every((slot, beside) => {
        const cell = cells[row]?.[column + 1 + beside];
        return cell ? isBlank(wordsOf(cell.node)) : !slot || slot.text.trim() === "";
      });
      return [{ at: answer.at, words: question.text, blockId: blockIdOf(asking.node), blank }];
    });
  });
  return onlyBlank(asked);
}

/** A line of a form's text, or a stretch that is none, as a table or a picture is. */
interface Line {
  kind: string;
  level: number;
  numbered: boolean;
  at: number;
  text: string;
  blockId: string;
}

function linesIn(node: ProseMirrorNode, at: number, listed = ""): Line[] {
  if (node.isTextblock || node.isLeaf || node.type.name === "table") {
    const heading = node.type.name === "heading";
    const level: unknown = node.attrs.level;
    const text = node.type.name === "table" ? INLINE_NODE : wordsOf(node);
    return [
      {
        kind: heading ? `heading ${level}` : listed,
        level: heading && typeof level === "number" ? level : Number.POSITIVE_INFINITY,
        numbered: listed === "orderedList" || /^\s*[QＱ(（]?\d{1,3}/iu.test(text),
        at,
        text,
        blockId: blockIdOf(node),
      },
    ];
  }
  const lines: Line[] = [];
  node.forEach((child, offset, index) => {
    const inList = node.type.name === "listItem" && index > 0 ? "" : listed;
    const list = /List$/u.test(node.type.name) ? node.type.name : inList;
    lines.push(...linesIn(child, at + 1 + offset, list));
  });
  return lines;
}

/** What a line asks before any boxes of its own: "Do you subcontract? ☐ Yes ☐ No". */
const questionIn = (text: string): string => {
  const [before = ""] = text.split(/[☐☑☒□■✓✔]/u);
  return isQuestion(before) ? before.trim() : "";
};

function blankInLines(lines: readonly Line[]): BlankAnswer[] {
  const byKind = new Map<string, Asked[]>();
  for (const [index, line] of lines.entries()) {
    const words = questionIn(line.text);
    if (words === "") continue;
    const onLine = line.text.trim() !== words;
    const heading = line.level < Number.POSITIVE_INFINITY;
    const after = lines.slice(index + 1);
    const end = after.findIndex(
      ({ kind, level, text }) =>
        (heading ? level <= line.level : level < Number.POSITIVE_INFINITY) ||
        (kind === line.kind && questionIn(text) !== ""),
    );
    const under = end < 0 ? after : after.slice(0, end);
    const answered = onLine
      ? !isBlank(line.text.slice(line.text.indexOf(words) + words.length))
      : under.some(({ text }) => !isBlank(text));
    // Two questions one after the other may share the answer under the second.
    if (!answered && !onLine && under.length === 0 && !heading && !line.numbered) continue;
    const asked = byKind.get(line.kind) ?? [];
    byKind.set(line.kind, asked);
    const { at } = onLine || !under[0] ? line : under[0];
    asked.push({ at, words, blockId: line.blockId, blank: !answered });
  }
  return [...byKind.values()].flatMap((asked) => (asked.length > 2 ? onlyBlank(asked) : []));
}

const linesOf = new WeakMap<ProseMirrorNode, readonly Line[]>();
const tablesOf = new WeakMap<ProseMirrorNode, readonly BlankAnswer[]>();

/** The unanswered questions of the document's forms, in order. */
export function blankAnswersOf(doc: ProseMirrorNode): BlankAnswer[] {
  const blanks: BlankAnswer[] = [];
  const lines: Line[] = [];
  doc.forEach((block, offset) => {
    const own = linesOf.get(block) ?? linesIn(block, 0);
    linesOf.set(block, own);
    for (const line of own) lines.push({ ...line, at: offset + line.at });
    if (block.isTextblock || block.isLeaf) return;
    let inTables = tablesOf.get(block);
    if (!inTables) {
      const found: BlankAnswer[] = [];
      const visit = (node: ProseMirrorNode, at: number) => {
        if (node.type.name === "table")
          found.push(...blankInTable(node).map((each) => ({ ...each, at: at + each.at })));
        else if (!node.isTextblock)
          node.forEach((child, inner) => {
            visit(child, at + 1 + inner);
          });
      };
      visit(block, 0);
      inTables = found;
      tablesOf.set(block, inTables);
    }
    for (const each of inTables) blanks.push({ ...each, at: offset + each.at });
  });
  return [...blanks, ...blankInLines(lines)].sort((a, b) => a.at - b.at);
}
