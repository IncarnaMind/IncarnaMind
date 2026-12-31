import * as Y from "yjs";
import { ANSWER_BLOCK, GENERATED_MARK } from "../core/api";

type StackItem = Y.UndoManager["undoStack"][number];

interface ClockRange {
  from: number;
  to: number;
}

type GeneratedRanges = Map<number, ClockRange[]>;

/** Clock ranges whose `GENERATED_MARK` was intentionally cleared by a step before Undo, keyed by its Redo item. */
const clearedOnRedo = new WeakMap<StackItem, Map<Y.XmlText, GeneratedRanges>>();

function inOlderAnswer(text: Y.XmlText): boolean {
  for (let at: unknown = text.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === ANSWER_BLOCK) return at.getAttribute("generatedMarks") !== true;
  }
  return false;
}

function addRange(ranges: GeneratedRanges, client: number, from: number, to: number): void {
  const list = ranges.get(client) ?? [];
  const last = list.at(-1);
  if (last && last.to === from) last.to = to;
  else list.push({ from, to });
  ranges.set(client, list);
}

const inRanges = (
  ranges: GeneratedRanges | undefined,
  client: number,
  clock: number,
  len: number,
) => ranges?.get(client)?.some((span) => clock >= span.from && clock + len <= span.to) ?? false;

function textsTouchedByGenerated(step: StackItem, doc: Y.Doc): Set<Y.XmlText> {
  const texts = new Set<Y.XmlText>();
  const scan = (set: StackItem["insertions"]) => {
    if (set.clients.size === 0) return;
    doc.transact((tr) => {
      Y.iterateDeletedStructs(tr, set, (struct) => {
        if (
          struct instanceof Y.Item &&
          struct.parent instanceof Y.XmlText &&
          struct.content instanceof Y.ContentFormat &&
          struct.content.key === GENERATED_MARK
        ) {
          texts.add(struct.parent);
        }
      });
    });
  };
  scan(step.insertions);
  scan(step.deletions);
  return texts;
}

/**
 * Guards surviving AI-written (`GENERATED_MARK`) spans across an Undo/Redo step whose format
 * markers touch `GENERATED_MARK`:
 * - Any surviving item that carried `GENERATED_MARK` before the step and loses it afterward gets
 *   `GENERATED_MARK` restored, except items whose `GENERATED_MARK` was deliberately cleared by the
 *   action being redone (e.g. "Mark as mine", detected when Undo flips them from unmarked to marked).
 */
export function guardGeneratedMarks(
  manager: Y.UndoManager,
  step: StackItem | undefined,
  isUndo: boolean,
): () => void {
  if (!step) return () => {};
  const doc = manager.doc;
  const texts = textsTouchedByGenerated(step, doc);
  if (texts.size === 0) return () => {};

  const excludedOnRedo = isUndo ? undefined : clearedOnRedo.get(step);
  const prevRedoTop = isUndo ? manager.redoStack.at(-1) : undefined;
  const wasGenerated = new Map<Y.XmlText, GeneratedRanges>();
  const wasUnmarked = new Map<Y.XmlText, GeneratedRanges>();

  for (const text of texts) {
    if (text.doc !== doc || text._item?.deleted) continue;
    const gen: GeneratedRanges = new Map();
    const unmarked: GeneratedRanges = new Map();
    const excluded = excludedOnRedo?.get(text);
    let generated = false;
    for (let item = text._start; item !== null; item = item.right) {
      if (item.deleted) continue;
      if (item.content instanceof Y.ContentFormat) {
        if (item.content.key === GENERATED_MARK) generated = item.content.value != null;
        continue;
      }
      if (!item.countable) continue;
      const from = item.id.clock;
      const to = from + item.length;
      if (generated) {
        if (!inRanges(excluded, item.id.client, from, item.length)) {
          addRange(gen, item.id.client, from, to);
        }
      } else if (isUndo) {
        addRange(unmarked, item.id.client, from, to);
      }
    }
    if (gen.size > 0) wasGenerated.set(text, gen);
    if (unmarked.size > 0) wasUnmarked.set(text, unmarked);
  }

  return () => {
    const pending: { text: Y.XmlText; at: number; length: number }[] = [];
    const gainedOnUndo = new Map<Y.XmlText, GeneratedRanges>();

    for (const text of texts) {
      if (text.doc !== doc || text._item?.deleted || inOlderAnswer(text)) continue;
      const gen = wasGenerated.get(text);
      const unmarked = wasUnmarked.get(text);
      if (!gen && !unmarked) continue;
      let generated = false;
      let pos = 0;
      const gained: GeneratedRanges = new Map();
      for (let item = text._start; item !== null; item = item.right) {
        if (item.deleted) continue;
        if (item.content instanceof Y.ContentFormat) {
          if (item.content.key === GENERATED_MARK) generated = item.content.value != null;
          continue;
        }
        if (!item.countable) continue;
        const len = item.length;
        const clock = item.id.clock;
        if (!generated && inRanges(gen, item.id.client, clock, len)) {
          const prev = pending.at(-1);
          if (prev && prev.text === text && prev.at + prev.length === pos) prev.length += len;
          else pending.push({ text, at: pos, length: len });
        } else if (generated && inRanges(unmarked, item.id.client, clock, len)) {
          addRange(gained, item.id.client, clock, clock + len);
        }
        pos += len;
      }
      if (gained.size > 0) gainedOnUndo.set(text, gained);
    }

    if (isUndo && gainedOnUndo.size > 0) {
      const redoStep = manager.redoStack.at(-1);
      if (redoStep && redoStep !== prevRedoTop) clearedOnRedo.set(redoStep, gainedOnUndo);
    }

    if (pending.length === 0) return;
    doc.transact(() => {
      for (const edit of pending) edit.text.format(edit.at, edit.length, { [GENERATED_MARK]: {} });
    }, "agent");
  };
}
