import type { KeyObject, KeyReading } from "./editorKeyRead";

export type KeyAction =
  | "Backspace"
  | "Delete"
  | "Control+Backspace"
  | "Control+Delete"
  | "Alt+Backspace"
  | "Alt+Delete"
  | "Meta+Backspace"
  | "Meta+Delete"
  | "Shift+Backspace"
  | "Shift+Delete"
  | "Control+h"
  | "Enter"
  | "Shift+Enter"
  | "letter"
  | "composition"
  | "Tab"
  | "Shift+Tab";

const backward = (key: KeyAction) => key.endsWith("Backspace") || key === "Control+h";
const forward = (key: KeyAction) => key.endsWith("Delete");
const word = (key: KeyAction) =>
  key !== "Control+h" && (key.startsWith("Control+") || key.startsWith("Alt+"));

function sameOutsideSelection(before: KeyReading, after: KeyReading, allowBreak = false): boolean {
  const normalize = (value: string) => (allowBreak ? value.replaceAll("\n", "") : value);
  return (
    normalize(after.visible) === normalize(before.visible) ||
    normalize(after.visible) === normalize(before.visibleOutsideSelection)
  );
}

function validDeletion(before: KeyReading, after: KeyReading, key: KeyAction): boolean {
  if (!before.selection.empty) return sameOutsideSelection(before, after);
  const all = Array.from(before.visible);
  const target = Array.from(before.visibleBeforeCaret).length;
  const afterText = after.visible;
  if (afterText === before.visible) return true;
  const candidates: Array<{ from: number; to: number }> = [];
  if (backward(key)) {
    for (let from = 0; from < target; from += 1)
      if (all.slice(0, from).join("") + all.slice(target).join("") === afterText)
        candidates.push({ from, to: target });
  } else {
    for (let to = target + 1; to <= all.length; to += 1)
      if (all.slice(0, target).join("") + all.slice(to).join("") === afterText)
        candidates.push({ from: target, to });
  }
  return candidates.some(({ from, to }) => {
    const removed = all.slice(from, to).join("");
    const currentLine = backward(key)
      ? before.visibleLineBeforeCaret
      : before.visibleLineAfterCaret;
    if (to - from > Array.from(currentLine).length) return false;
    if (key === "Meta+Backspace" || key === "Meta+Delete")
      return to - from <= Array.from(currentLine).length;
    if (word(key)) {
      const words = [...new Intl.Segmenter("en", { granularity: "word" }).segment(removed)].filter(
        (part) => part.isWordLike,
      );
      return words.length <= 1;
    }
    let start = 0;
    for (const part of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(
      before.visible,
    )) {
      const end = start + Array.from(part.segment).length;
      if (start <= from && to <= end) return true;
      start = end;
    }
    return false;
  });
}

function targetTouches(item: KeyObject, reading: KeyReading, key: KeyAction): boolean {
  const { from, empty, ranges } = reading.selection;
  if (!empty) return ranges.some((r) => item.from < r.to && item.to > r.from);
  if (backward(key)) return item.from < from && item.to >= from;
  if (forward(key)) return item.from <= from && item.to > from;
  return item.from <= from && item.to >= from;
}

function grouped(items: readonly KeyObject[]): Map<string, { text: string; attributes: string[] }> {
  const result = new Map<string, { text: string; attributes: string[] }>();
  for (const item of items) {
    const value = JSON.parse(item.value) as { text?: unknown; attrs?: unknown; proposal?: unknown };
    const record = result.get(item.key) ?? { text: "", attributes: [] };
    record.text += typeof value.text === "string" ? value.text : "";
    const attrs = JSON.stringify(value.attrs ?? value.proposal ?? null);
    if (!record.attributes.includes(attrs)) record.attributes.push(attrs);
    result.set(item.key, record);
  }
  return result;
}

function hiddenTextAfter(id: string, reading: KeyReading): string | null {
  const matching = reading.marks.filter(
    (mark) => mark.key === `proposalDelete:${id}` || mark.key === `proposalBlock:${id}:delete`,
  );
  if (matching.length === 0) return reading.hidden[id] ?? null;
  return matching
    .map((mark) => {
      const value = JSON.parse(mark.value) as { text?: unknown };
      return typeof value.text === "string" ? value.text : "";
    })
    .join("");
}

export function keyProblems(before: KeyReading, after: KeyReading, key: KeyAction): string[] {
  const problems: string[] = [];
  if (
    before.selection.empty &&
    (backward(key) || forward(key) || key === "Enter" || key === "Shift+Enter") &&
    Math.abs(after.visibleBlocks - before.visibleBlocks) +
      Math.abs(after.visibleBreaks - before.visibleBreaks) >
      1
  )
    problems.push("more than one line or text block changed");
  for (const [id, text] of Object.entries(before.hidden))
    if (hiddenTextAfter(id, after) !== text) problems.push(`hidden text changed: ${id}`);
  for (const item of before.objects) {
    if (!item.hidden && targetTouches(item, before, key)) continue;
    const kept = after.objects.find((next) => next.key === item.key);
    if (!kept || kept.value !== item.value)
      problems.push(`${item.hidden ? "hidden object" : "neighbour"} changed: ${item.key}`);
  }
  const beforeMarks = grouped(before.marks);
  const afterMarks = grouped(after.marks);
  for (const [id, value] of beforeMarks) {
    const ranges = before.marks.filter((mark) => mark.key === id);
    if (ranges.some((range) => targetTouches(range, before, key))) continue;
    if (JSON.stringify(afterMarks.get(id)) !== JSON.stringify(value))
      problems.push(`neighbour changed: ${id}`);
  }
  if (backward(key) || forward(key)) {
    if (!validDeletion(before, after, key)) problems.push("more or different visible text changed");
  } else if (key === "letter" || key === "composition") {
    const added = key === "letter" ? "x" : "潮汐";
    if (before.selection.kind === "cell") {
      // Typing over a CellSelection clears the selected cells and inserts into the cell without
      // changing any visible text outside the selected cells.
      let matched = false;
      for (
        let at = after.visible.indexOf(added);
        at >= 0;
        at = after.visible.indexOf(added, at + 1)
      ) {
        if (
          after.visible.slice(0, at) + after.visible.slice(at + added.length) ===
          before.visibleOutsideSelection
        ) {
          matched = true;
          break;
        }
      }
      if (!matched) problems.push("typed text landed elsewhere or replaced words");
    } else {
      const left = before.visibleBeforeCaret;
      const right = before.visible.slice(left.length + before.visibleSelected.length);
      if (after.visible !== left + added + right)
        problems.push("typed text landed elsewhere or replaced words");
    }
  } else {
    const lineBreak = key === "Enter" || key === "Shift+Enter";
    if (!sameOutsideSelection(before, after, lineBreak))
      problems.push("a key changed other visible words");
  }
  problems.push(...after.screenProblems);
  return problems;
}
