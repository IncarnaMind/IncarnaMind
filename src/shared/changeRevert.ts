/**
 * The revert of an applied change, snapshotting only the Blocks it touches (#4200): a whole Note
 * took about 35 ms of each change on a 1 MB Note.
 */
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../core/api";
import {
  type AppliedBlockRevertEntry,
  diffFragmentSnapshots,
  type ProposalMatch,
  snapshotFragment,
} from "./appliedBlockRevert";
import { readProposalAttribute, readProposalRef } from "./proposals";

interface Look {
  holds: boolean;
  print: number;
}

const isProposalKey = (key: string): boolean =>
  [PROPOSAL_INSERT_MARK, PROPOSAL_DELETE_MARK].some(
    (mark) => key === mark || key.startsWith(`${mark}--`),
  );

const mix = (print: number, id: Y.ID): number =>
  Math.imul(Math.imul(print ^ id.client, 0x01000193) ^ id.clock, 0x01000193);

/**
 * One walk of a type's items: whether it holds a Proposal `match` picks, and a print of the items
 * it shows, which any write to it changes (a new item, or one deleted).
 */
function look(
  type: Pick<Y.AbstractType<unknown>, "_map" | "_start">,
  match: ProposalMatch,
  seen: Look,
): void {
  for (const item of type._map.values()) if (!item.deleted) seen.print = mix(seen.print, item.id);
  if (type instanceof Y.XmlElement) {
    const attribute = readProposalAttribute(type.getAttribute(PROPOSAL_ATTRIBUTE));
    if (attribute && match(attribute)) seen.holds = true;
  }
  for (let item = type._start; item; item = item.right) {
    if (item.deleted) continue;
    seen.print = mix(seen.print, item.id);
    const { content } = item;
    if (content instanceof Y.ContentFormat) {
      const ref = isProposalKey(content.key) ? readProposalRef(content.value) : null;
      if (ref && match(ref)) seen.holds = true;
    } else if (content instanceof Y.ContentType) {
      look(content.type, match, seen);
    }
  }
}

function looks(blocks: Y.XmlFragment, match: ProposalMatch): Map<string, Look> {
  const found = new Map<string, Look>();
  for (const block of blocks.toArray()) {
    if (!(block instanceof Y.XmlElement)) continue;
    const id = block.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id !== "string" || id === "") continue;
    const seen = { holds: false, print: 0x811c9dc5 };
    look(block, match, seen);
    found.set(id, seen);
  }
  return found;
}

/**
 * Runs `change` and returns how to put back what it changed, from snapshots of only the Blocks
 * holding a Proposal `match` picks. A change that reaches another Block it didn't add keeps no
 * revert: its words from before are gone once the change lands, and an Undo must not miss them.
 */
export function revertOfChange(
  blocks: Y.XmlFragment,
  match: ProposalMatch,
  kind: string,
  change: () => void,
): AppliedBlockRevertEntry[] | undefined {
  const before = looks(blocks, match);
  const watched = new Set([...before].filter(([, seen]) => seen.holds).map(([id]) => id));
  const snapshot = snapshotFragment(blocks, match, watched);
  change();
  const after = looks(blocks, () => false);
  const reached = new Set<string>();
  for (const [id, seen] of before) {
    if (after.get(id)?.print !== seen.print && !watched.has(id)) reached.add(id);
  }
  if (reached.size > 0) {
    console.warn(
      `An applied change (${kind}) reached ${reached.size} Block(s) beyond its Proposals: it keeps no Undo of its own.`,
    );
    return undefined;
  }
  const changed = new Set(watched);
  for (const [id, seen] of after) if (before.get(id)?.print !== seen.print) changed.add(id);
  return diffFragmentSnapshots(snapshot, snapshotFragment(blocks, undefined, changed));
}
