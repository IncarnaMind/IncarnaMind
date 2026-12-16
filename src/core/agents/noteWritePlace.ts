import type * as Y from "yjs";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { pendingProposals } from "../../shared/proposals";
import type { ToldVersionsState } from "./namedNotePlaces";
import { InvalidNoteWrite, invalidNoteWrite } from "./noteWriteRefusal";
import { type NamedChange, type NamedNote, settledOf } from "./proposals";
import { AgentRefusedError } from "./refusals";

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

export type AskedChange =
  | { kind: "rewrite"; name: string; n: number; text: string }
  | { kind: "remove"; name: string; n: number }
  | { kind: "add"; name: string; n: number | null; end?: true; text: string };

/** "¶3", "¶3+", "¶+" or "¶end+"; "¶3✓", as read_mind marks this run's own change, is ¶3. */
export const PARAGRAPH_NAME = /^¶(?:(\d{1,5})[✓✗]?(\+?)|(end)\+|\+)$/;

export type Say = (key: MessageKey, params?: MessageParams) => string;

/** Tracks versions already landed by earlier `start_writing` turns on one Note in the same request. */
export interface ReplyWritingLandedVersion {
  readonly acceptedFromVersions: ReadonlySet<string>;
  readonly landedVersion: string;
  readonly landedSettled: string;
}

/** Whether every change is an add that can land in an empty Note without a prior read (#4033). */
export const isFirstWriteAddOnly = (changes: readonly AskedChange[]): boolean =>
  changes.every(
    (change) =>
      change.kind === "add" && (change.end === true || change.n === null || change.n === 0),
  );

/** Parses one insertion place for `start_writing`, requiring a `+` form (`¶0+`, `¶end+`, `¶3+`, `¶+`). */
export function parseInsertionPlace(
  value: unknown,
  t: Say,
  lastName?: () => string | null,
): Extract<AskedChange, { kind: "add" }> {
  const name = typeof value === "string" ? value.trim() : "";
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
  const isEnd = read[3] === "end";
  if (isEnd) return { kind: "add", name, n: null, end: true, text: "x" };
  if (n === null || read[2] === "+") return { kind: "add", name, n, text: "x" };
  throw invalidNoteWrite(t, "paragraph", "agents.propose.insertOnly", { name });
}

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

/**
 * Advances a back-to-back `start_writing` call in the same turn past the version written by an
 * earlier reply-writing (which had no tool return channel to hand the new version back), only while
 * the Note's settled version still matches that landing.
 */
export function advanceReplyWritingTarget(input: {
  blocks: Y.XmlFragment;
  note: NamedNote;
  asked: Extract<AskedChange, { kind: "add" }>;
  version: string;
  lastLanded: ReplyWritingLandedVersion | undefined;
  versions: ReadonlyMap<string, ToldVersionsState>;
  key: string;
  pairingId: string;
  reaches: (attributes: Record<string, unknown>) => boolean;
  t: Say;
}): { asked: Extract<AskedChange, { kind: "add" }>; version: string; paragraph: string } {
  const { blocks, note, asked, version, lastLanded, versions, key, pairingId, reaches, t } = input;
  if (!lastLanded?.acceptedFromVersions.has(version)) {
    return { asked, version, paragraph: asked.name };
  }
  const settled = settledOf(blocks, pairingId, reaches);
  if (settled.version !== lastLanded.landedSettled) {
    return { asked, version, paragraph: asked.name };
  }
  if (asked.end || asked.n === null || asked.n === 0) {
    return { asked, version: lastLanded.landedVersion, paragraph: asked.name };
  }
  if (version === "" || version === lastLanded.landedVersion) {
    return { asked, version, paragraph: asked.name };
  }
  const then = versions.get(key)?.told.find((each) => each.version === version);
  if (!then) return { asked, version, paragraph: asked.name };
  throwIfOutOfRange([asked], then.blocks, t);
  if (then.known !== null && !then.known.has(asked.n)) {
    return { asked, version, paragraph: asked.name };
  }
  const blockId = then.blocks.get(asked.n);
  if (blockId === undefined) return { asked, version, paragraph: asked.name };
  const moved = note.paragraphs.find((p) => p.blockId === blockId);
  if (!moved) return { asked, version, paragraph: asked.name };
  const nextN = Number(moved.name.slice(1));
  const nextName = `¶${nextN}+`;
  return {
    asked: { kind: "add", name: nextName, n: nextN, text: asked.text },
    version: lastLanded.landedVersion,
    paragraph: nextName,
  };
}

/** Rejects writing into a Note whose only content is a waiting first-write proposal. */
export function assertNotFirstWaiting(
  blocks: Y.XmlFragment,
  note: NamedNote,
  forUser: (ref: { request: string }) => boolean,
  t: Say,
): void {
  if (
    note.paragraphs.length === 0 &&
    pendingProposals(blocks).filter((ref) => forUser(ref)).length > 0
  ) {
    throw new AgentRefusedError("waiting", t("agents.propose.firstWaiting"));
  }
}
