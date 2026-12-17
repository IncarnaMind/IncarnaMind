import type * as Y from "yjs";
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
