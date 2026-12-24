import type { MessageKey, MessageParams } from "../../shared/i18n";
import { resolveChangeEnd, TOP_ENDED_AT, type ToldVersionEntry } from "./namedNotePlaces";
import { InvalidNoteWrite, invalidNoteWrite } from "./noteWriteRefusal";
import type { NamedChange, NamedNote } from "./proposals";

export type AskedChange =
  | { kind: "rewrite"; name: string; n: number; text: string }
  | { kind: "remove"; name: string; n: number }
  | { kind: "add"; name: string; n: number | null; end?: true; text: string };

/** "¶3", "¶3+", "¶+" or "¶end+"; "¶3✓", as read_mind marks this run's own change, is ¶3. */
export const PARAGRAPH_NAME = /^¶(?:(\d{1,5})[✓✗]?(\+?)|(end)\+|\+)$/;

export type Say = (key: MessageKey, params?: MessageParams) => string;

/** Whether every change is an add that can land in an empty Note without a prior read (#4033). */
export const isFirstWriteAddOnly = (changes: readonly AskedChange[]): boolean =>
  changes.every(
    (change) =>
      change.kind === "add" && (change.end === true || change.n === null || change.n === 0),
  );

/** Places one resolved change at a time in `note`, tracking prior anchors and duplicate targets. */
export function createChangePlacer(note: NamedNote, t: Say): (change: AskedChange) => NamedChange {
  const titled = note.paragraphs[0]?.name === "¶0";
  const count = note.paragraphs.length - (titled ? 1 : 0);
  const last = note.paragraphs.at(-1)?.name ?? null;
  const endN = last !== null ? Number(last.slice(1)) : 0;
  const indexByName = new Map(note.paragraphs.map((paragraph, index) => [paragraph.name, index]));
  const named = new Set<number>();
  let before: number | null = null;
  return (change: AskedChange): NamedChange => {
    const n = change.kind === "add" && change.end ? endN : (change.n ?? before ?? endN);
    const at = indexByName.get(`¶${n}`);
    if (at === undefined) {
      if (n === 0 && change.kind === "add") {
        before = n;
        return { kind: "add", after: null, text: change.text };
      }
      throw new InvalidNoteWrite(
        note.paragraphs.length === 0
          ? t("agents.propose.noParagraphs", { name: change.name })
          : titled && count === 0
            ? t("agents.propose.outOfRange.titleOnly", { name: change.name })
            : t(titled ? "agents.propose.outOfRange.titled" : "agents.propose.outOfRange", {
                name: change.name,
                count,
              }),
        "paragraph",
      );
    }
    const paragraph = note.paragraphs[at];
    if (change.kind !== "add" && paragraph?.leftOut && !paragraph.chosen) {
      throw invalidNoteWrite(t, "paragraph", "agents.propose.leftOut", {
        name: paragraph.name,
        command: t("question.context.include"),
      });
    }
    if (change.kind !== "add" && named.has(at)) {
      throw invalidNoteWrite(t, "paragraph", "agents.propose.twice", { name: change.name });
    }
    before = n;
    if (change.kind === "add") return { kind: "add", after: at, text: change.text };
    named.add(at);
    return change.kind === "remove"
      ? { kind: "remove", at }
      : { kind: "rewrite", at, text: change.text };
  };
}

/** The changes, each for the named paragraph it is for, by its place in `note`. */
export function placeChanges(
  asked: readonly AskedChange[],
  note: NamedNote,
  t: Say,
): NamedChange[] {
  const place = createChangePlacer(note, t);
  return asked.map(place);
}

export function throwIfOutOfRange(
  resolvedAsked: readonly AskedChange[],
  blocksMap: ReadonlyMap<number, string>,
  t: Say,
): void {
  const hasTitle = blocksMap.has(0);
  for (const change of resolvedAsked) {
    if ((change.kind === "add" && change.end) || change.n === null) continue;
    if (change.n === 0 && change.kind === "add") continue;
    if (blocksMap.get(change.n) !== undefined) continue;
    throw new InvalidNoteWrite(
      blocksMap.size === 0
        ? t("agents.propose.noParagraphs", { name: change.name })
        : hasTitle && blocksMap.size === 1
          ? t("agents.propose.outOfRange.titleOnly", { name: change.name })
          : t(hasTitle ? "agents.propose.outOfRange.titled" : "agents.propose.outOfRange", {
              name: change.name,
              count: blocksMap.size - (hasTitle ? 1 : 0),
            }),
      "paragraph",
    );
  }
}

/** Resolves an opening bare `¶+` add against the conversation's last call (#4033, #4852). */
export function resolveBareAdd(input: {
  note: NamedNote;
  effective: ToldVersionEntry;
  now: ReadonlyMap<string, number>;
  waitingStillPending: boolean;
  waitingRejected: boolean;
  waitingAccepted: boolean;
  t: Say;
}): {
  goesOn: number | undefined;
  placedAtEndFromRead: boolean;
  placedAfterAccepted: string | null;
} {
  const { note, effective, now, waitingStillPending, waitingRejected, waitingAccepted, t } = input;
  const noteTitled = note.paragraphs[0]?.name === "¶0";
  if (effective.act === "waiting") {
    if (waitingStillPending) throw invalidNoteWrite(t, "waiting", "agents.propose.bareAddWaiting");
    if (waitingRejected) throw invalidNoteWrite(t, "declined", "agents.propose.bareAddDeclined");
    if (!waitingAccepted) throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddChanged");
    const ended = effective.waitingEnd ? resolveChangeEnd(effective.waitingEnd, note) : null;
    const resolvedEnd = ended === null ? undefined : ended === TOP_ENDED_AT ? 0 : now.get(ended);
    if (resolvedEnd === undefined) {
      throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddAcceptedUnknown");
    }
    return {
      goesOn: resolvedEnd,
      placedAtEndFromRead: false,
      placedAfterAccepted: resolvedEnd === 0 ? (noteTitled ? "¶0" : "top") : `¶${resolvedEnd}`,
    };
  }
  if (effective.act === "read" || effective.act === "given") {
    return { goesOn: undefined, placedAtEndFromRead: true, placedAfterAccepted: null };
  }
  const resolvedEnd =
    effective.endedAt === undefined
      ? undefined
      : effective.endedAt === TOP_ENDED_AT
        ? 0
        : now.get(effective.endedAt);
  if (resolvedEnd === undefined) {
    throw invalidNoteWrite(t, "paragraph", "agents.propose.bareAddUnknown");
  }
  return { goesOn: resolvedEnd, placedAtEndFromRead: false, placedAfterAccepted: null };
}
