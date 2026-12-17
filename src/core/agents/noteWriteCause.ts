import * as Y from "yjs";
import { TEXT_BLOCKS } from "../../shared/proposals";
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
 * Where an add goes after a Block the User emptied, still in the Note but with no name now: after
 * the paragraph or heading just before it, by its number today, or at the top when it is the
 * Note's first Block. Undefined when it is gone, or follows a tab's start, a table or any other
 * Block, as the add would land in that tab or table instead (#4392).
 */
export function afterUnnamed(
  blocks: Y.XmlFragment,
  now: ReadonlyMap<string, number>,
  blockId: string,
): number | undefined {
  const top = blocks.toArray();
  const at = top.findIndex(
    (child) => child instanceof Y.XmlElement && child.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId,
  );
  if (at <= 0) return at === 0 ? 0 : undefined;
  const before = top[at - 1];
  if (!(before instanceof Y.XmlElement) || !TEXT_BLOCKS.has(before.nodeName)) return undefined;
  const id = before.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" ? now.get(id) : undefined;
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
