import type { NodeJSON } from "../../shared/blockJson";
import { readProposalAttribute } from "../../shared/proposals";
import {
  type DocumentVersionText,
  PROPOSAL_ATTRIBUTE,
  type WordChangeRequest,
  type WordLook,
} from "../api";
import type { WordStructure } from "../documents/formats/docxImport";
import { type Changes, createChanges, replaced } from "./changes";
import { acceptedBlocks, withoutPlaces } from "./content";
import { diffBlocks, type Unit } from "./diffBlocks";
import { diffText } from "./diffText";
import { checkUnits } from "./selfCheck";

/** Units checked at a time, so a long file never holds the app up. */
const CHECKED_AT_ONCE = 100;

export interface BuiltRedline {
  blocks: NodeJSON[];
  changes: Map<string, WordChangeRequest>;
  prints: Map<string, string>;
}

/** The two drafts can't be shown as one Note that gives back either: `kinds` are the Blocks that kept it from it. */
export class RedlineNotRightError extends Error {
  constructor(readonly kinds: string[]) {
    super("The redline doesn't give both drafts back.");
    this.name = "RedlineNotRightError";
  }
}

const whole = (unit: Unit, changes: Changes): Unit => ({
  ...unit,
  shown: replaced(unit.before, unit.after, changes),
});

function changesIn(nodes: readonly NodeJSON[], ids: Set<string>): Set<string> {
  for (const node of nodes) {
    const ref = readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE]);
    if (ref) ids.add(ref.id);
    for (const mark of node.marks ?? []) {
      if (typeof mark.attrs?.request === "string") ids.add(mark.attrs.request);
    }
    changesIn(node.content ?? [], ids);
  }
  return ids;
}

/**
 * The units with every one that came back wrong shown as a whole-Block change instead, or an
 * error where that is wrong too: a redline opens only when accepting all of it gives draft 2 and
 * rejecting all of it draft 1.
 */
async function rightUnits(
  units: readonly Unit[],
  changes: Changes,
): Promise<{ units: Unit[]; prints: Map<string, string> }> {
  const right = [...units];
  const prints = new Map<string, string>();
  const changed = units.flatMap((unit, at) => (unit.changed ? [at] : []));
  for (let from = 0; from < changed.length; from += CHECKED_AT_ONCE) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const at = changed.slice(from, from + CHECKED_AT_ONCE);
    const first = checkUnits(at.map((each) => right[each] as Unit));
    for (const [id, print] of first.prints) prints.set(id, print);
    if (first.wrong.length === 0) continue;
    const wrong = at.filter((each) => first.wrong.includes(right[each] as Unit));
    for (const each of wrong) right[each] = whole(right[each] as Unit, changes);
    const second = checkUnits(wrong.map((each) => right[each] as Unit));
    if (second.wrong.length > 0) {
      const blocks = second.wrong.flatMap((unit) => [...unit.before, ...unit.after]);
      throw new RedlineNotRightError([...new Set(blocks.map((block) => block.type))]);
    }
    for (const [id, print] of second.prints) prints.set(id, print);
  }
  return { units: right, prints };
}

function shownRedline(
  units: readonly Unit[],
  prints: Map<string, string>,
  changes: Changes,
): BuiltRedline {
  const blocks = units.flatMap((unit) => unit.shown);
  const shown = changesIn(blocks, new Set());
  return {
    blocks,
    changes: new Map([...changes.made].filter(([id]) => shown.has(id))),
    prints,
  };
}

/** Two drafts' files as one redline of draft 2. */
export async function buildRedline(
  earlier: WordStructure,
  current: WordStructure,
  currentAt: string,
): Promise<BuiltRedline> {
  const changes = createChanges(currentAt);
  const units = diffBlocks(
    withoutPlaces(acceptedBlocks(earlier.blocks)),
    acceptedBlocks(current.blocks),
    changes,
  );
  const { units: right, prints } = await rightUnits(units, changes);
  return shownRedline(right, prints, changes);
}

/** The same where draft 1, `earlier`, is kept as its text alone. */
export async function buildTextRedline(
  earlier: DocumentVersionText["pages"],
  currentText: DocumentVersionText["pages"],
  current: WordStructure,
  currentAt: string,
): Promise<BuiltRedline> {
  const changes = createChanges(currentAt);
  const units = diffText(earlier, currentText, acceptedBlocks(current.blocks), changes);
  const { units: right, prints } = await rightUnits(units, changes);
  return shownRedline(right, prints, changes);
}

/** Draft 2's look with the styles draft 1's own words name, each kept under a key made of what it says. */
export const lookOfBoth = (earlier: WordLook, current: WordLook): WordLook => ({
  ...current,
  paragraphs: { ...earlier.paragraphs, ...current.paragraphs },
  runs: { ...earlier.runs, ...current.runs },
  tables: { ...earlier.tables, ...current.tables },
  cells: { ...earlier.cells, ...current.cells },
});
