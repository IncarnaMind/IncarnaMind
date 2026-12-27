import type * as Y from "yjs";
import { verificationOf } from "../../../shared/verification";
import type { MindCheckEarly } from "../../api";
import { claimTextOf, everySentence, type SelectedSentence } from "./sentences";

export interface HeldEarlyShare {
  readonly held: ReadonlyMap<string, unknown>;
  readonly landed: ReadonlySet<string>;
  readonly refused: ReadonlySet<string>;
}

/**
 * Locates unlanded sentences currently held by a shared Check, scanning only the blocks those
 * sentences live in so edits to a long Note stay O(|held|) instead of re-reading the whole Note
 * (#4036).
 */
export function heldEarlySentences(
  blocks: Y.XmlFragment,
  share: HeldEarlyShare,
  lineIdOf: (
    sentence: Pick<SelectedSentence, "blockId" | "occurrence" | "text"> & { said: string },
  ) => string,
): MindCheckEarly["sentences"] {
  const activeLines: string[] = [];
  const heldBlockIds = new Set<string>();
  for (const line of share.held.keys()) {
    if (share.landed.has(line) || share.refused.has(line)) continue;
    activeLines.push(line);
    const sep = line.indexOf("\u0000");
    if (sep > 0) heldBlockIds.add(line.slice(0, sep));
  }
  if (activeLines.length === 0) return [];
  if (blocks.doc && verificationOf(blocks.doc) !== null) return [];
  const byId = new Map<string, SelectedSentence>();
  for (const sentence of everySentence(blocks, {
    onlyBlockIds: heldBlockIds,
    noteHeadings: true,
  })) {
    const id = lineIdOf({
      blockId: sentence.blockId,
      occurrence: sentence.occurrence,
      text: sentence.text,
      said: claimTextOf(sentence),
    });
    if (!byId.has(id)) byId.set(id, sentence);
  }
  const out: MindCheckEarly["sentences"] = [];
  for (const line of activeLines) {
    const current = byId.get(line);
    if (!current) continue;
    out.push({
      from: { blockId: current.blockId, offset: current.from },
      to: { blockId: current.blockId, offset: current.to },
      text: current.text,
      occurrence: current.occurrence,
    });
  }
  return out;
}
