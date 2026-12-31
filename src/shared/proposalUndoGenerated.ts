import * as Y from "yjs";
import { ANSWER_BLOCK, GENERATED_MARK } from "../core/api";

type StackItem = Y.UndoManager["undoStack"][number];
interface Span {
  from: number;
  to: number;
}
type RangeMap = Map<number, Span[]>;
type TargetRanges = [bare: RangeMap, gen: RangeMap];

interface StepMarks {
  deleted: TargetRanges;
  cleared: RangeMap;
}

const stepMarks = new WeakMap<StackItem, StepMarks>();

const marksOf = (step: StackItem): StepMarks => {
  let marks = stepMarks.get(step);
  if (!marks) {
    marks = { deleted: [new Map(), new Map()], cleared: new Map() };
    stepMarks.set(step, marks);
  }
  return marks;
};

function inOlderAnswer(text: Y.XmlText): boolean {
  for (let at: unknown = text.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === ANSWER_BLOCK) return at.getAttribute("generatedMarks") !== true;
  }
  return false;
}

function addRange(ranges: RangeMap, client: number, from: number, to: number): void {
  if (from >= to) return;
  let list = ranges.get(client);
  if (!list) {
    list = [];
    ranges.set(client, list);
  }
  const last = list.at(-1);
  if (last && last.to === from) last.to = to;
  else list.push({ from, to });
}

function splitRange(
  ranges: RangeMap | undefined,
  client: number,
  from: number,
  to: number,
): { hits: Span[]; rest: Span[] } {
  const list = ranges?.get(client);
  if (!list || list.length === 0) return { hits: [], rest: [{ from, to }] };
  const hits: Span[] = [];
  let rest: Span[] = [{ from, to }];
  for (const cut of list) {
    const a = Math.max(from, cut.from);
    const b = Math.min(to, cut.to);
    if (a >= b) continue;
    hits.push({ from: a, to: b });
    rest = rest.flatMap((p) =>
      b <= p.from || a >= p.to
        ? [p]
        : [
            ...(a > p.from ? [{ from: p.from, to: a }] : []),
            ...(b < p.to ? [{ from: b, to: p.to }] : []),
          ],
    );
  }
  return { hits, rest };
}

/** Follows Yjs `.redone` links so ownership-cleared ranges stay valid across later delete/undo pairs. */
function expandRedone(doc: Y.Doc, ranges: RangeMap): RangeMap {
  const expanded: RangeMap = new Map();
  const follow = (client: number, from: number, to: number) => {
    addRange(expanded, client, from, to);
    for (let clock = from; clock < to; ) {
      const struct = Y.getItem(doc.store, Y.createID(client, clock));
      if (!(struct instanceof Y.Item)) break;
      const len = Math.min(struct.id.clock + struct.length, to) - clock;
      if (struct.redone !== null) {
        const nextFrom = struct.redone.clock + (clock - struct.id.clock);
        follow(struct.redone.client, nextFrom, nextFrom + len);
      }
      clock += Math.max(1, len);
    }
  };
  for (const [client, list] of ranges) {
    for (const span of list) follow(client, span.from, span.to);
  }
  return expanded;
}

function walkLive(
  text: Y.XmlText,
  visit: (item: Y.Item, pos: number, generated: boolean) => void,
): void {
  let generated = false;
  let pos = 0;
  for (let item = text._start; item !== null; item = item.right) {
    if (item.deleted) continue;
    if (item.content instanceof Y.ContentFormat) {
      if (item.content.key === GENERATED_MARK) generated = item.content.value != null;
      continue;
    }
    if (!item.countable) continue;
    visit(item, pos, generated);
    pos += item.length;
  }
}

function recordTrackedStep(step: StackItem, tr: Y.Transaction, restoring: boolean): void {
  const marks = marksOf(step);
  for (const target of tr.changed.keys()) {
    if (!(target instanceof Y.XmlText) || inOlderAnswer(target)) continue;
    let genBefore = false;
    let genAfter = false;
    for (let item = target._start; item !== null; item = item.right) {
      const existed = item.id.clock < (tr.beforeState.get(item.id.client) ?? 0);
      const justDeleted = item.deleted && Y.isDeleted(tr.deleteSet, item.id);
      const wasLive = existed && (!item.deleted || justDeleted);
      if (item.content instanceof Y.ContentFormat) {
        if (item.content.key === GENERATED_MARK) {
          const value = item.content.value != null;
          if (wasLive) genBefore = value;
          if (!item.deleted) genAfter = value;
        }
        continue;
      }
      if (!item.countable || !wasLive) continue;
      const from = item.id.clock;
      const to = from + item.length;
      if (justDeleted) {
        if (genBefore) {
          addRange(marks.deleted[1], item.id.client, from, to);
        } else {
          const { hits, rest } = splitRange(marks.cleared, item.id.client, from, to);
          for (const h of hits) addRange(marks.deleted[1], item.id.client, h.from, h.to);
          for (const r of rest) addRange(marks.deleted[0], item.id.client, r.from, r.to);
        }
      } else if (!item.deleted && !restoring && genBefore && !genAfter) {
        addRange(marks.cleared, item.id.client, from, to);
      }
    }
  }
}

export interface GeneratedGuard {
  begin(step: StackItem | undefined, isUndo: boolean): () => void;
  detach(): void;
}

/**
 * Tracks pre-deletion `GENERATED_MARK` state and deliberate ownership changes ("Mark as mine")
 * on every step captured by `manager`, so Undo and Redo restore each brought-back word with the
 * exact `GENERATED_MARK` state it had before removal while preserving surviving words' marks.
 */
export function attachGeneratedGuard(manager: Y.UndoManager): GeneratedGuard {
  const doc = manager.doc;
  let pendingStep: StackItem | null = null;
  let restoring = false;

  const onStackItem = (event: { stackItem: StackItem }) => {
    pendingStep = event.stackItem;
  };
  const onAfterTransaction = (tr: Y.Transaction) => {
    if (!pendingStep) return;
    const step = pendingStep;
    pendingStep = null;
    recordTrackedStep(step, tr, restoring);
  };

  manager.on("stack-item-added", onStackItem);
  manager.on("stack-item-updated", onStackItem);
  doc.on("afterTransaction", onAfterTransaction);

  const detach = () => {
    manager.off("stack-item-added", onStackItem);
    manager.off("stack-item-updated", onStackItem);
    doc.off("afterTransaction", onAfterTransaction);
  };

  const begin = (step: StackItem | undefined, isUndo: boolean): (() => void) => {
    if (!step) return () => {};
    restoring = true;
    const inverseStack = isUndo ? manager.redoStack : manager.undoStack;
    const prevInverseTop = inverseStack.at(-1);
    const popped = stepMarks.get(step);
    const cleared = popped?.cleared.size ? expandRedone(doc, popped.cleared) : undefined;

    const texts = new Set<Y.XmlText>();
    for (const set of [step.insertions, step.deletions]) {
      if (set.clients.size === 0) continue;
      doc.transact((tr) => {
        Y.iterateDeletedStructs(tr, set, (s) => {
          if (s instanceof Y.Item && s.parent instanceof Y.XmlText) texts.add(s.parent);
        });
      });
    }

    const beforeState = new Map<number, number>();
    for (const [client, structs] of doc.store.clients) {
      const last = structs.at(-1);
      if (last) beforeState.set(client, last.id.clock + last.length);
    }

    const desired = new Map<Y.XmlText, TargetRanges>();
    const wasOlderAnswer = new Set<Y.XmlText>();
    const addDesired = (text: Y.XmlText, gen: 0 | 1, client: number, from: number, to: number) => {
      let pair = desired.get(text);
      if (!pair) {
        pair = [new Map(), new Map()];
        desired.set(text, pair);
      }
      addRange(pair[gen], client, from, to);
    };

    for (const text of texts) {
      if (text.doc !== doc || text._item?.deleted) continue;
      if (inOlderAnswer(text)) {
        wasOlderAnswer.add(text);
        continue;
      }
      walkLive(text, (item, _pos, generated) => {
        const from = item.id.clock;
        const { hits, rest } = splitRange(cleared, item.id.client, from, from + item.length);
        for (const h of hits) addDesired(text, isUndo ? 1 : 0, item.id.client, h.from, h.to);
        for (const r of rest) addDesired(text, generated ? 1 : 0, item.id.client, r.from, r.to);
      });
    }

    return () => {
      restoring = false;
      const inverseStep = inverseStack.at(-1);
      if (cleared && inverseStep && inverseStep !== prevInverseTop) {
        const into = marksOf(inverseStep).cleared;
        for (const [client, list] of cleared) {
          for (const span of list) addRange(into, client, span.from, span.to);
        }
      }

      if (popped && step.deletions.clients.size > 0) {
        doc.transact((tr) => {
          Y.iterateDeletedStructs(tr, step.deletions, (struct) => {
            if (!(struct instanceof Y.Item) || !struct.countable || struct.redone === null) return;
            const redoneId = struct.redone;
            if (redoneId.clock < (beforeState.get(redoneId.client) ?? 0)) return;
            const redoneItem = Y.getItem(doc.store, redoneId);
            if (!(redoneItem instanceof Y.Item) || !(redoneItem.parent instanceof Y.XmlText))
              return;
            const target = redoneItem.parent;
            texts.add(target);
            const from = struct.id.clock;
            const to = from + struct.length;
            const shift = redoneId.clock - from;
            for (const gen of [0, 1] as const) {
              const { hits } = splitRange(popped.deleted[gen], struct.id.client, from, to);
              for (const h of hits)
                addDesired(target, gen, redoneId.client, h.from + shift, h.to + shift);
            }
          });
        });
      }

      const pending: { text: Y.XmlText; at: number; length: number; gen: boolean }[] = [];
      for (const text of texts) {
        if (
          text.doc !== doc ||
          text._item?.deleted ||
          inOlderAnswer(text) ||
          wasOlderAnswer.has(text)
        ) {
          continue;
        }
        const pair = desired.get(text);
        if (!pair) continue;
        walkLive(text, (item, pos, generated) => {
          const from = item.id.clock;
          const { hits } = splitRange(
            pair[generated ? 0 : 1],
            item.id.client,
            from,
            from + item.length,
          );
          for (const h of hits) {
            const at = pos + (h.from - from);
            const length = h.to - h.from;
            const prev = pending.at(-1);
            if (
              prev &&
              prev.text === text &&
              prev.gen === !generated &&
              prev.at + prev.length === at
            ) {
              prev.length += length;
            } else {
              pending.push({ text, at, length, gen: !generated });
            }
          }
        });
      }

      if (pending.length === 0) return;
      doc.transact(() => {
        for (const edit of pending) {
          edit.text.format(edit.at, edit.length, { [GENERATED_MARK]: edit.gen ? {} : null });
        }
      }, "agent");
    };
  };

  return { begin, detach };
}
