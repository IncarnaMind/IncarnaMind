import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE } from "../api";
import {
  type ToldVersionEntry,
  type ToldVersionsState,
  versionFromOtherAgent,
  versionFromOtherNote,
} from "./namedNotePlaces";
import { type Settled, settledOf } from "./proposals";

export type ChangedCause =
  | "changedByYou"
  | "changedByAnotherAgent"
  | "changedByUser"
  | "versionOutOfDate"
  | "wrongNoteVersion";

/** Whether the pairing wrote to the Note after it was told `then`; a read after the write replaces its entry. */
export function wroteSince(kept: ToldVersionsState | undefined, then: ToldVersionEntry): boolean {
  if (!kept || then.settled === kept.wrote) return false;
  const since = kept.told.slice(kept.told.indexOf(then) + 1);
  return since.some((each) => each.act !== "read" || each.settled === kept.wrote);
}

/** Who changed a Note since the version a write names: its own last write, another AI or the User. */
export function changedCause(input: {
  blocks: Y.XmlFragment;
  version: string;
  versions: ReadonlyMap<string, ToldVersionsState>;
  kept: ToldVersionsState | undefined;
  then: ToldVersionEntry | undefined;
  settled: Settled;
  pairingId: string;
  mindId: string;
}): ChangedCause {
  const { blocks, version, versions, kept, then, settled, pairingId, mindId } = input;
  if (!then && versionFromOtherNote(versions, pairingId, mindId, version)) {
    return "wrongNoteVersion";
  }
  if (kept?.wrote === settled.version) return "changedByYou";
  const otherAgent = versionFromOtherAgent(
    versions,
    pairingId,
    mindId,
    settledOf(blocks, "", () => false).version,
    (otherPairingId) => settledOf(blocks, otherPairingId, () => false).version,
  );
  if (otherAgent) return "changedByAnotherAgent";
  return then ? "changedByUser" : "versionOutOfDate";
}

/**
 * Where an add goes after a Block that is still in the Note but has no name now, as a paragraph the
 * User emptied: after the last named paragraph before it, by its number today; 0 with none before
 * it, undefined once the Block is gone.
 */
export function afterUnnamed(
  blocks: Y.XmlFragment,
  now: ReadonlyMap<string, number>,
  blockId: string,
): number | undefined {
  let last = 0;
  const visit = (node: Y.XmlFragment | Y.XmlElement): boolean => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (id === blockId) return true;
      last = (typeof id === "string" && now.get(id)) || last;
      if (visit(child)) return true;
    }
    return false;
  };
  return visit(blocks) ? last : undefined;
}

/** What a write beside other edits needs to know of the Note: who changed it, and where an add goes. */
export interface Beside {
  cause: () => ChangedCause;
  after: (blockId: string) => number | undefined;
}

export function besideOf(
  input: Parameters<typeof changedCause>[0] & { now: ReadonlyMap<string, number> },
): Beside {
  return {
    cause: () => changedCause(input),
    after: (blockId) => afterUnnamed(input.blocks, input.now, blockId),
  };
}
