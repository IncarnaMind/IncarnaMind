import * as Y from "yjs";
import { ANSWER_BLOCK, GENERATED_MARK } from "../core/api";

type StackItem = Y.UndoManager["undoStack"][number];

interface ClockRange {
  from: number;
  to: number;
}

export type GeneratedRanges = Map<number, ClockRange[]>;

function inOlderAnswer(text: Y.XmlText): boolean {
  for (let at: unknown = text.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === ANSWER_BLOCK) return at.getAttribute("generatedMarks") !== true;
  }
  return false;
}

/**
 * Records surviving AI-written (`GENERATED_MARK`) clock ranges on any text whose `GENERATED_MARK`
 * format markers this Undo/Redo step is about to change, so a later agent insertion that
 * piggybacked on a User-origin `generated` marker keeps its mark after Undo/Redo. On Redo, a
 * format-only step (no countable items in `step.insertions`, such as Redo of "Mark as mine") is
 * skipped so deliberate ownership changes still clear `GENERATED_MARK`.
 */
export function snapshotGenerated(
  step: StackItem | undefined,
  doc: Y.Doc,
  isUndo: boolean,
): Map<Y.XmlText, GeneratedRanges> {
  const result = new Map<Y.XmlText, GeneratedRanges>();
  if (!step) return result;
  const texts = new Set<Y.XmlText>();
  const withContent = new Set<Y.XmlText>();
  if (step.insertions.clients.size > 0) {
    doc.transact((tr) => {
      Y.iterateDeletedStructs(tr, step.insertions, (struct) => {
        if (!(struct instanceof Y.Item) || !(struct.parent instanceof Y.XmlText)) return;
        if (
          struct.content instanceof Y.ContentFormat &&
          struct.content.key === GENERATED_MARK &&
          struct.content.value != null
        ) {
          texts.add(struct.parent);
        } else if (struct.countable) {
          withContent.add(struct.parent);
        }
      });
    });
  }
  if (isUndo && step.deletions.clients.size > 0) {
    doc.transact((tr) => {
      Y.iterateDeletedStructs(tr, step.deletions, (struct) => {
        if (
          struct instanceof Y.Item &&
          struct.parent instanceof Y.XmlText &&
          struct.content instanceof Y.ContentFormat &&
          struct.content.key === GENERATED_MARK &&
          struct.content.value == null
        ) {
          texts.add(struct.parent);
        }
      });
    });
  }
  for (const text of texts) {
    if (!isUndo && !withContent.has(text)) continue;
    if (text.doc !== doc || text._item?.deleted) continue;
    const ranges: GeneratedRanges = new Map();
    let generated = false;
    for (let item = text._start; item !== null; item = item.right) {
      if (item.deleted) continue;
      if (item.content instanceof Y.ContentFormat) {
        if (item.content.key === GENERATED_MARK) generated = item.content.value != null;
        continue;
      }
      if (!item.countable || !generated) continue;
      const list = ranges.get(item.id.client) ?? [];
      const from = item.id.clock;
      const to = from + item.length;
      const last = list.at(-1);
      if (last && last.to === from) last.to = to;
      else list.push({ from, to });
      ranges.set(item.id.client, list);
    }
    if (ranges.size > 0) result.set(text, ranges);
  }
  return result;
}

/** Re-applies `GENERATED_MARK` to surviving items that lost it when Undo/Redo removed an earlier marker. */
export function restoreGeneratedMarks(
  doc: Y.Doc,
  before: ReadonlyMap<Y.XmlText, GeneratedRanges>,
): void {
  const pending: { text: Y.XmlText; at: number; length: number }[] = [];
  for (const [text, ranges] of before) {
    if (text.doc !== doc || text._item?.deleted || inOlderAnswer(text)) continue;
    let generated = false;
    let pos = 0;
    for (let item = text._start; item !== null; item = item.right) {
      if (item.deleted) continue;
      if (item.content instanceof Y.ContentFormat) {
        if (item.content.key === GENERATED_MARK) generated = item.content.value != null;
        continue;
      }
      if (!item.countable) continue;
      const len = item.length;
      if (!generated) {
        const list = ranges.get(item.id.client);
        const clock = item.id.clock;
        if (list?.some((span) => clock >= span.from && clock + len <= span.to)) {
          const prev = pending.at(-1);
          if (prev && prev.text === text && prev.at + prev.length === pos) prev.length += len;
          else pending.push({ text, at: pos, length: len });
        }
      }
      pos += len;
    }
  }
  if (pending.length === 0) return;
  doc.transact(() => {
    for (const edit of pending) edit.text.format(edit.at, edit.length, { [GENERATED_MARK]: {} });
  }, "agent");
}
