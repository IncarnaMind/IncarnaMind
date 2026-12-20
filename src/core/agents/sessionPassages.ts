import type { AgentCheckPassage } from "./access/checkTypes";
import type { AgentPassage } from "./access/readTypes";
import type { RunGrant } from "./askedChecks";

/** Short instruction added to `how` on any Check page that names at least one held Passage (#4036). */
export const HELD_PASSAGES_LINE =
  "Passages marked `held: true` were given in full earlier in this session; if you no longer have one in front of you, call `read_passages` with its `passageId` (or `passageIds`) and `cited: true`.";

/** Hidden delivery metadata attached to formatted Passages without changing their MCP JSON shape. */
export interface PassageDeliveryMeta {
  readonly contentHash: string;
  readonly whole: boolean;
}

/** What one delivered Passage records in a Check session's held-Passage set (#4036). */
export interface HeldPassageIdentity {
  readonly passageId: string;
  readonly text: string;
  readonly timedText?: string;
  readonly contentHash?: string;
  readonly whole?: boolean;
}

const passageMeta = new WeakMap<object, PassageDeliveryMeta>();

export function notePassageMeta(passage: object, meta: PassageDeliveryMeta | undefined): void {
  if (meta) passageMeta.set(passage, meta);
}

export const passageMetaOf = (passage: object): PassageDeliveryMeta | undefined =>
  passageMeta.get(passage);

/** Wraps an `AgentPassage` with its page `ref`, preserving its delivery metadata for commit. */
export function withCheckRef(ref: string, passage: AgentPassage): AgentCheckPassage {
  const entry: AgentCheckPassage = { ref, ...passage };
  notePassageMeta(entry, passageMetaOf(passage));
  return entry;
}

/** Names a Passage this session already holds without repeating its text (#4036). */
export function asHeldCheckPassage(ref: string, passage: AgentPassage): AgentCheckPassage {
  return {
    ref,
    passageId: passage.passageId,
    documentId: passage.documentId,
    document: passage.document,
    location: passage.location,
    held: true,
  };
}

/** Appends `HELD_PASSAGES_LINE` (and any omitted-evidence note) when a page names held Passages. */
export function checkHowWithNotes(
  how: string,
  passages: readonly AgentCheckPassage[],
  omittedNote?: string,
): string {
  const withHeld = passages.some((each) => each.held === true)
    ? `${how}\n${HELD_PASSAGES_LINE}`
    : how;
  return omittedNote ? `${withHeld}\n${omittedNote}` : withHeld;
}

/** Optional `heldPassages` spread for `Done<T>` when Passages were delivered in full (#4036). */
export function heldPassagesField(
  include: boolean,
  passages:
    | readonly { passageId: string; text?: string; timedText?: string; held?: true }[]
    | undefined,
): { heldPassages?: readonly HeldPassageIdentity[] } {
  if (!include || !passages || passages.length === 0) return {};
  const list = heldIdentitiesOf(passages);
  return list.length > 0 ? { heldPassages: list } : {};
}

/** Extracts recordable identities for Passages actually delivered in full on a Check or read result. */
export function heldIdentitiesOf(
  passages: readonly {
    passageId: string;
    text?: string;
    timedText?: string;
    held?: true;
  }[],
): HeldPassageIdentity[] {
  const out: HeldPassageIdentity[] = [];
  for (const passage of passages) {
    if (passage.held === true || typeof passage.text !== "string") continue;
    const meta = passageMetaOf(passage);
    out.push({
      passageId: passage.passageId,
      text: passage.text,
      ...(passage.timedText !== undefined && { timedText: passage.timedText }),
      ...(meta && { contentHash: meta.contentHash, whole: meta.whole }),
    });
  }
  return out;
}

const exactKey = (passage: { passageId: string; text: string; timedText?: string }) =>
  `${passage.passageId}\u0000${passage.text}\u0000${passage.timedText ?? ""}`;

export interface SessionPassages {
  isHeld(passage: AgentPassage): boolean;
  remember(passages: readonly HeldPassageIdentity[]): void;
}

/**
 * Per-connection record of Passages already handed in full to one Check button session (#4036).
 * Kept per `AgentAccess` connection (never shared across sessions or across reconnects under the
 * same grant) so a named Passage only ever points at text this program session received.
 */
export function createSessionPassages(): SessionPassages {
  const exact = new Set<string>();
  const wholeByPassage = new Map<string, Set<string>>();
  return {
    isHeld(passage) {
      if (exact.has(exactKey(passage))) return true;
      const meta = passageMetaOf(passage);
      return Boolean(
        meta?.contentHash && wholeByPassage.get(passage.passageId)?.has(meta.contentHash),
      );
    },
    remember(passages) {
      for (const each of passages) {
        exact.add(exactKey(each));
        if (each.whole && each.contentHash) {
          let hashes = wholeByPassage.get(each.passageId);
          if (!hashes) {
            hashes = new Set();
            wholeByPassage.set(each.passageId, hashes);
          }
          hashes.add(each.contentHash);
        }
      }
    },
  };
}

export interface SessionPassagesHandle {
  readonly isHeld: ((passage: AgentPassage) => boolean) | undefined;
  remember(passages: readonly HeldPassageIdentity[] | undefined, intact: boolean): void;
}

const NO_SESSION_PASSAGES: SessionPassagesHandle = {
  isHeld: undefined,
  remember: () => undefined,
};

/** Attaches delivered whole-Passage identities from a `read_passages` result when `cited` is true. */
export function withReadHeldPassages<T, D extends { result: T }>(
  done: D,
  cited: boolean,
): D & { heldPassages?: readonly HeldPassageIdentity[] } {
  if (!cited || typeof done.result !== "object" || done.result === null) return done;
  const rec = done.result as {
    passages?: readonly { passageId: string; text?: string; timedText?: string }[];
    documents?: readonly {
      passages: readonly { passageId: string; text?: string; timedText?: string }[];
    }[];
  };
  const passages = Array.isArray(rec.passages)
    ? rec.passages
    : Array.isArray(rec.documents)
      ? rec.documents.flatMap((doc) => doc.passages)
      : undefined;
  const field = heldPassagesField(true, passages);
  return field.heldPassages ? { ...done, ...field } : done;
}

/** Per-connection Check-button Passage tracker; conversations and standalone connections stay untouched. */
export function sessionPassagesOf(grant: RunGrant | undefined): SessionPassagesHandle {
  if (grant?.kind !== "check") return NO_SESSION_PASSAGES;
  const session = createSessionPassages();
  return {
    isHeld: session.isHeld,
    remember(passages, intact) {
      if (intact && passages && passages.length > 0) session.remember(passages);
    },
  };
}
