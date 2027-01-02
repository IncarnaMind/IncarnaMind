import * as Y from "yjs";
import { GENERATED_MARK, PROPOSAL_INSERT_MARK } from "../core/api";
import { keyedMarkOf } from "./markKeys";

type StackItem = Y.UndoManager["undoStack"][number];

export interface ClockSpan {
  readonly client: number;
  readonly from: number;
  readonly to: number;
}

function walkTextTransition(
  text: Y.XmlText,
  tr: Y.Transaction,
  visit: (
    item: Y.Item,
    genBefore: boolean,
    genAfter: boolean,
    insBefore: number,
    insAfter: number,
  ) => void,
): void {
  let genBefore = false;
  let genAfter = false;
  const insBefore = new Set<string>();
  const insAfter = new Set<string>();
  for (let item = text._start; item !== null; item = item.right) {
    const existed = item.id.clock < (tr.beforeState.get(item.id.client) ?? 0);
    const justDeleted = item.deleted && Y.isDeleted(tr.deleteSet, item.id);
    const wasLive = existed && (!item.deleted || justDeleted);
    if (item.content instanceof Y.ContentFormat) {
      const { key, value } = item.content;
      if (key === GENERATED_MARK) {
        const on = value != null;
        if (wasLive) genBefore = on;
        if (!item.deleted) genAfter = on;
      } else if (keyedMarkOf(key) === PROPOSAL_INSERT_MARK) {
        const on = value != null;
        if (wasLive) {
          if (on) insBefore.add(key);
          else insBefore.delete(key);
        }
        if (!item.deleted) {
          if (on) insAfter.add(key);
          else insAfter.delete(key);
        }
      }
      continue;
    }
    if (!item.deleted && existed && item.countable) {
      visit(item, genBefore, genAfter, insBefore.size, insAfter.size);
    }
  }
}

function subtractSpans(
  from: number,
  to: number,
  client: number,
  cuts: readonly ClockSpan[] | undefined,
): { from: number; to: number }[] {
  let rest = [{ from, to }];
  if (!cuts?.length) return rest;
  for (const cut of cuts) {
    if (cut.client !== client) continue;
    rest = rest.flatMap((part) => {
      const a = Math.max(part.from, cut.from);
      const b = Math.min(part.to, cut.to);
      if (a >= b) return [part];
      return [
        ...(a > part.from ? [{ from: part.from, to: a }] : []),
        ...(b < part.to ? [{ from: b, to: part.to }] : []),
      ];
    });
    if (rest.length === 0) break;
  }
  return rest;
}

function resolveRedoneSpans(
  doc: Y.Doc,
  spans: readonly ClockSpan[] | undefined,
): ClockSpan[] | undefined {
  if (!spans?.length) return undefined;
  const out: ClockSpan[] = [];
  const queue: ClockSpan[] = [...spans];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const span = queue.pop();
    if (!span || span.from >= span.to) continue;
    const key = `${span.client}:${span.from}:${span.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(span);
    const structs = doc.store.clients.get(span.client);
    if (!structs?.length) continue;
    let lo = 0;
    let hi = structs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const s = structs[mid];
      if (s && s.id.clock + s.length <= span.from) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < structs.length; i++) {
      const struct = structs[i];
      if (!struct || struct.id.clock >= span.to) break;
      if (!(struct instanceof Y.Item) || !struct.redone) continue;
      const overlapFrom = Math.max(span.from, struct.id.clock);
      const overlapTo = Math.min(span.to, struct.id.clock + struct.length);
      if (overlapFrom >= overlapTo) continue;
      const offset = overlapFrom - struct.id.clock;
      queue.push({
        client: struct.redone.client,
        from: struct.redone.clock + offset,
        to: struct.redone.clock + offset + (overlapTo - overlapFrom),
      });
    }
  }
  return out;
}

/**
 * Keeps `GENERATED_MARK` on surviving waiting insertions (`PROPOSAL_INSERT_MARK`) across Undo and
 * Redo, while honouring an explicit User "Mark as mine" on that waiting insertion when redone.
 */
export function createPendingGeneratedGuard(manager: Y.UndoManager) {
  const explicitlyCleared = new WeakMap<StackItem, ClockSpan[]>();
  const doc = manager.doc;

  const onTracked = (tr: Y.Transaction) => {
    if (tr.origin === manager || !manager.trackedOrigins.has(tr.origin)) return;
    const step = manager.undoStack.at(-1);
    if (!step) return;
    for (const target of tr.changed.keys()) {
      if (!(target instanceof Y.XmlText)) continue;
      walkTextTransition(target, tr, (item, genBefore, genAfter, insBefore) => {
        if (insBefore <= 0 || !genBefore || genAfter) return;
        const list = explicitlyCleared.get(step) ?? [];
        list.push({ client: item.id.client, from: item.id.clock, to: item.id.clock + item.length });
        explicitlyCleared.set(step, list);
      });
    }
  };
  doc.on("afterTransaction", onTracked);

  return {
    recordLost(tr: Y.Transaction, lost: Map<Y.XmlText, ClockSpan[]>) {
      if (tr.origin !== manager) return;
      for (const target of tr.changed.keys()) {
        if (!(target instanceof Y.XmlText)) continue;
        walkTextTransition(target, tr, (item, genBefore, genAfter, insBefore, insAfter) => {
          if (insBefore <= 0 || insAfter <= 0 || !genBefore || genAfter) return;
          const list = lost.get(target) ?? [];
          list.push({
            client: item.id.client,
            from: item.id.clock,
            to: item.id.clock + item.length,
          });
          lost.set(target, list);
        });
      }
    },
    restoreLost(
      isUndo: boolean,
      applied: StackItem | null,
      prevOppositeTop: StackItem | undefined,
      lost: ReadonlyMap<Y.XmlText, readonly ClockSpan[]>,
    ) {
      const nextOppositeTop = isUndo ? manager.redoStack.at(-1) : manager.undoStack.at(-1);
      if (applied && nextOppositeTop && nextOppositeTop !== prevOppositeTop) {
        const carried = explicitlyCleared.get(applied);
        if (carried) explicitlyCleared.set(nextOppositeTop, carried);
      }
      if (lost.size === 0) return;
      const skip =
        !isUndo && applied ? resolveRedoneSpans(doc, explicitlyCleared.get(applied)) : undefined;
      const pending: { text: Y.XmlText; at: number; length: number }[] = [];
      for (const [text, spans] of lost) {
        if (text.doc !== doc || text._item?.deleted) continue;
        let gen = false;
        const ins = new Set<string>();
        let pos = 0;
        for (let item = text._start; item !== null; item = item.right) {
          if (item.deleted) continue;
          if (item.content instanceof Y.ContentFormat) {
            if (item.content.key === GENERATED_MARK) gen = item.content.value != null;
            else if (keyedMarkOf(item.content.key) === PROPOSAL_INSERT_MARK) {
              if (item.content.value != null) ins.add(item.content.key);
              else ins.delete(item.content.key);
            }
            continue;
          }
          if (!item.countable) continue;
          if (!gen && ins.size > 0) {
            const from = item.id.clock;
            const to = from + item.length;
            for (const wanted of spans) {
              if (wanted.client !== item.id.client) continue;
              const lo = Math.max(from, wanted.from);
              const hi = Math.min(to, wanted.to);
              if (lo >= hi) continue;
              for (const part of subtractSpans(lo, hi, item.id.client, skip)) {
                const at = pos + (part.from - from);
                const length = part.to - part.from;
                const prev = pending.at(-1);
                if (prev && prev.text === text && prev.at + prev.length === at) {
                  prev.length += length;
                } else {
                  pending.push({ text, at, length });
                }
              }
            }
          }
          pos += item.length;
        }
      }
      if (pending.length === 0) return;
      doc.transact(() => {
        for (const edit of pending) {
          edit.text.format(edit.at, edit.length, { [GENERATED_MARK]: {} });
        }
      }, "agent");
    },
    stop() {
      doc.off("afterTransaction", onTracked);
    },
  };
}
