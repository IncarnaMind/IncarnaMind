import * as Y from "yjs";
import { ANSWER_BLOCK, GENERATED_MARK } from "../core/api";
import {
  addClockRange,
  type ClockRangeMap,
  expandRedoneRanges,
  splitClockRange,
} from "./clockRanges";

type StackItem = Y.UndoManager["undoStack"][number];
type TargetRanges = [bare: ClockRangeMap, gen: ClockRangeMap];

interface StepMarks {
  deleted: TargetRanges;
  cleared: ClockRangeMap;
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

function inOlderAnswer(text: Y.XmlText, tr?: Y.Transaction): boolean {
  for (let at: unknown = text.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName !== ANSWER_BLOCK) continue;
    if (at.getAttribute("generatedMarks") !== true) return true;
    if (tr) {
      for (const [changed, props] of tr.changed) {
        if (changed instanceof Y.XmlElement && changed === at && props.has("generatedMarks")) {
          return true;
        }
      }
    }
    return false;
  }
  return false;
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

function recordTrackedStep(
  step: StackItem | null,
  tr: Y.Transaction,
  restoring: boolean,
  preSurvived: Map<Y.XmlText, TargetRanges> | null,
): void {
  const marks = step ? marksOf(step) : null;
  for (const target of tr.changed.keys()) {
    if (!(target instanceof Y.XmlText) || inOlderAnswer(target, tr)) continue;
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
        if (!marks) continue;
        if (genBefore) {
          addClockRange(marks.deleted[1], item.id.client, from, to);
        } else {
          const { hits, rest } = splitClockRange(marks.cleared, item.id.client, from, to);
          for (const h of hits) addClockRange(marks.deleted[1], item.id.client, h.from, h.to);
          for (const r of rest) addClockRange(marks.deleted[0], item.id.client, r.from, r.to);
        }
      } else if (!item.deleted) {
        if (preSurvived) {
          let pair = preSurvived.get(target);
          if (!pair) {
            pair = [new Map(), new Map()];
            preSurvived.set(target, pair);
          }
          addClockRange(pair[genBefore ? 1 : 0], item.id.client, from, to);
        } else if (marks && !restoring && genBefore && !genAfter) {
          addClockRange(marks.cleared, item.id.client, from, to);
        }
      }
    }
  }
}

export interface GeneratedGuard {
  begin(isUndo: boolean): (applied: StackItem | null) => void;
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
  let appliedTr: Y.Transaction | null = null;
  let appliedInverse: StackItem | null = null;
  let preSurvived: Map<Y.XmlText, TargetRanges> | null = null;

  const onStackItem = (event: { stackItem: StackItem }) => {
    pendingStep = event.stackItem;
  };
  const onAfterTransaction = (tr: Y.Transaction) => {
    const step = pendingStep;
    pendingStep = null;
    if (restoring) {
      if (tr.origin !== manager) return;
      appliedTr = tr;
      if (step) appliedInverse = step;
      recordTrackedStep(step, tr, true, preSurvived);
      return;
    }
    if (step) recordTrackedStep(step, tr, false, null);
  };

  manager.on("stack-item-added", onStackItem);
  manager.on("stack-item-updated", onStackItem);
  doc.on("afterTransaction", onAfterTransaction);

  const detach = () => {
    manager.off("stack-item-added", onStackItem);
    manager.off("stack-item-updated", onStackItem);
    doc.off("afterTransaction", onAfterTransaction);
  };

  const begin = (isUndo: boolean): ((applied: StackItem | null) => void) => {
    restoring = true;
    appliedTr = null;
    appliedInverse = null;
    const survived = new Map<Y.XmlText, TargetRanges>();
    preSurvived = survived;

    return (applied: StackItem | null) => {
      const tr = appliedTr;
      const inverseStep = appliedInverse;
      restoring = false;
      appliedTr = null;
      appliedInverse = null;
      preSurvived = null;
      if (!applied || !tr) return;

      const popped = stepMarks.get(applied);
      const cleared = popped?.cleared.size ? expandRedoneRanges(doc, popped.cleared) : undefined;
      if (cleared && inverseStep) {
        const into = marksOf(inverseStep).cleared;
        for (const [client, list] of cleared) {
          for (const span of list) addClockRange(into, client, span.from, span.to);
        }
      }

      const texts = new Set<Y.XmlText>(survived.keys());
      const desired = new Map<Y.XmlText, TargetRanges>();
      const addDesired = (
        text: Y.XmlText,
        gen: 0 | 1,
        client: number,
        from: number,
        to: number,
      ) => {
        let pair = desired.get(text);
        if (!pair) {
          pair = [new Map(), new Map()];
          desired.set(text, pair);
        }
        addClockRange(pair[gen], client, from, to);
      };

      for (const [text, [preBare, preGen]] of survived) {
        for (const [gen, map] of [
          [0, preBare],
          [1, preGen],
        ] as const) {
          for (const [client, list] of map) {
            for (const span of list) {
              const { hits, rest } = splitClockRange(cleared, client, span.from, span.to);
              for (const h of hits) addDesired(text, isUndo ? 1 : 0, client, h.from, h.to);
              for (const r of rest) addDesired(text, gen, client, r.from, r.to);
            }
          }
        }
      }

      if (popped && applied.deletions.clients.size > 0) {
        doc.transact((scanTr) => {
          Y.iterateDeletedStructs(scanTr, applied.deletions, (struct) => {
            if (!(struct instanceof Y.Item) || !struct.countable || struct.redone === null) return;
            const redoneId = struct.redone;
            if (redoneId.clock < (tr.beforeState.get(redoneId.client) ?? 0)) return;
            const redoneItem = Y.getItem(doc.store, redoneId);
            if (!(redoneItem instanceof Y.Item) || !(redoneItem.parent instanceof Y.XmlText))
              return;
            const target = redoneItem.parent;
            texts.add(target);
            const from = struct.id.clock;
            const to = from + struct.length;
            const shift = redoneId.clock - from;
            for (const gen of [0, 1] as const) {
              const { hits } = splitClockRange(popped.deleted[gen], struct.id.client, from, to);
              for (const h of hits) {
                addDesired(target, gen, redoneId.client, h.from + shift, h.to + shift);
              }
            }
          });
        });
      }

      const pending: { text: Y.XmlText; at: number; length: number; gen: boolean }[] = [];
      for (const text of texts) {
        if (text.doc !== doc || text._item?.deleted || inOlderAnswer(text, tr)) continue;
        const pair = desired.get(text);
        if (!pair) continue;
        walkLive(text, (item, pos, generated) => {
          const from = item.id.clock;
          const { hits } = splitClockRange(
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
