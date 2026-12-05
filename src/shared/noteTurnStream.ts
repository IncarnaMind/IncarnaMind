import type { NoteStep, NoteTurnEvent } from "../core/api";

export const NOTE_TURN_STREAM_READY = "host:note-turn-stream-ready";

/** A desktop event carries either every step or just the indexed changes to its last event. */
export type NoteTurnPacket = NoteTurnEvent & {
  stepChanges?: { length: number; indexes: number[] };
};

export function noteTurnPacket(
  event: NoteTurnEvent,
  previous: NoteStep[] | undefined,
  sameStep: (previous: NoteStep | undefined, current: NoteStep) => boolean,
): NoteTurnPacket {
  if (!previous) return event;
  const indexes: number[] = [];
  const steps = event.steps.filter((step, index) => {
    if (sameStep(previous[index], step)) return false;
    indexes.push(index);
    return true;
  });
  return steps.length < event.steps.length || event.steps.length !== previous.length
    ? { ...event, steps, stepChanges: { length: event.steps.length, indexes } }
    : event;
}

export function receiveNoteTurns() {
  const working = new Map<string, NoteStep[]>();
  return ({ stepChanges, ...event }: NoteTurnPacket): NoteTurnEvent => {
    const previous = working.get(event.turnId);
    if (stepChanges && previous) {
      const { length, indexes } = stepChanges;
      if (indexes.length === 0 && previous.length === length) {
        event.steps = previous;
      } else {
        const steps = previous.slice(0, length);
        for (const [index, step] of event.steps.entries()) {
          const at = indexes[index];
          if (at !== undefined) steps[at] = step;
        }
        event.steps = steps;
      }
    }
    if (event.state === "working") working.set(event.turnId, event.steps);
    else working.delete(event.turnId);
    return event;
  };
}
