import * as Y from "yjs";
import { markValueOf } from "../../shared/markKeys";
import { readProposalAttribute, readProposalRef } from "../../shared/proposals";
import { PROPOSAL_ATTRIBUTE, PROPOSAL_DELETE_MARK } from "../api";
import type { Say } from "./noteWritePlace";
import type { NamedNote } from "./proposals";

/** Names the agent knew that now identify the same Blocks by different names. */
export function renamedKnown(
  before: readonly { name: string; blockId: string }[],
  now: NamedNote,
  known: ReadonlySet<number> | null,
  t: Say,
): string | undefined {
  const names = new Map<string, string | null>();
  const add = (id: string, name: string) => {
    const previous = names.get(id);
    names.set(id, previous === undefined || previous === name ? name : null);
  };
  for (const paragraph of now.paragraphs) {
    if (paragraph.takes !== undefined) add(paragraph.takes, paragraph.name);
    add(paragraph.blockId, paragraph.name);
  }
  const ranges: { from: number; end: number; to: number; newEnd: number }[] = [];
  let ambiguous = false;
  for (const paragraph of before) {
    const from = Number(paragraph.name.slice(1));
    const current = names.get(paragraph.blockId);
    if (known !== null && !known.has(from)) continue;
    if (current === null) {
      ambiguous = true;
      continue;
    }
    if (current === undefined) continue;
    const to = Number(current.slice(1));
    if (from === to) continue;
    const previous = ranges.at(-1);
    if (previous && from === previous.end + 1 && to === previous.newEnd + 1) {
      previous.end = from;
      previous.newEnd = to;
    } else ranges.push({ from, end: from, to, newEnd: to });
  }
  if (ranges.length === 0 && !ambiguous) return undefined;
  const lines = ranges.slice(0, 5).map(({ from, end, to, newEnd }) =>
    from === end
      ? t("agents.propose.renamed.one", { from: `¶${from}`, to: `¶${to}` })
      : t("agents.propose.renamed.range", {
          from: `¶${from}`,
          end: `¶${end}`,
          to: `¶${to}`,
          newEnd: `¶${newEnd}`,
        }),
  );
  if (ranges.length > 5 || ambiguous) lines.push(t("agents.propose.renamed.more"));
  return lines.join(" ");
}

export function renamedWrite(
  written: {
    readBefore: readonly { name: string; blockId: string }[];
    rewrittenIds: ReadonlySet<string>;
    now: NamedNote;
    prevKnown: ReadonlySet<number> | null;
  },
  t: Say,
): string | undefined {
  return renamedKnown(
    written.readBefore.filter((each) => !written.rewrittenIds.has(each.blockId)),
    written.now,
    written.prevKnown,
    t,
  );
}

/** Whether this change still has words or Blocks shown as removed. */
export function showsRemoved(parent: Y.XmlFragment | Y.XmlElement, request: string): boolean {
  return parent.toArray().some((child) => {
    if (child instanceof Y.XmlText) {
      return (child.toDelta() as { attributes?: Record<string, unknown> }[]).some(
        (run) =>
          readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes))?.request === request,
      );
    }
    if (!(child instanceof Y.XmlElement)) return false;
    const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
    return (
      (proposal?.request === request && proposal.kind === "delete") || showsRemoved(child, request)
    );
  });
}
