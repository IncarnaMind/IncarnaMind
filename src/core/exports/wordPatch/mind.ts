/**
 * A Mind imported from a Word file, and the Blocks it was imported as, in one
 * shape (#105): JSON nodes, as the import made them, flattened into the counterparts
 * that match the document's XML one for one. A paragraph, a heading or a list
 * item's paragraph is a `w:p`; a table, a `w:tbl`; a kept-as-is Block, the
 * element it names. Lists are flat in Word, so a list's items are counterparts of
 * their own, with the list they are in.
 */
import * as Y from "yjs";
import type { MarkJSON, NodeJSON } from "../../../shared/blockJson";
import { withoutInertBrackets } from "../../../shared/inertBrackets";
import { markValueOf } from "../../../shared/markKeys";
import type { TableColumnState } from "../../../shared/omittedColumns";
import { readProposalAttribute, readProposalRef, TABLE_PARTS } from "../../../shared/proposals";
import { readWordAtom } from "../../../shared/wordFiles";
import { marksOfRun } from "../../answers/blocks";
import {
  ANSWER_BLOCK,
  CALCULATED_FIGURE_NODE,
  GENERATED_MARK,
  KEPT_USER_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "../../api";
import { type Pendings, pendingOf, type ReviewReading } from "../../mindText";
import { childTableState, tableNodeAttrs } from "../wordTableChanges";
import { type ListPlace, listPlaceOf } from "./lists";

export { marksOf, NO_MARKS, sameMarks, type TextMarks, withFileFormat } from "./marks";
export type { ListPlace };

/** What changes still waiting do to a node as a whole: its `proposal` attribute. */
export function nodePendings(node: NodeJSON, review: ReviewReading | undefined): Pendings {
  const attribute = readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE]);
  const pending = attribute ? pendingOf(attribute, review) : undefined;
  if (!attribute || !pending) return {};
  return attribute.kind === "insert" ? { inserted: pending } : { deleted: pending };
}

/** What changes still waiting do to a text node: its marks. */
export function textPendings(node: NodeJSON, review: ReviewReading | undefined): Pendings {
  const attrsOf = (type: string) => node.marks?.find((mark) => mark.type === type)?.attrs;
  const inserted = pendingOf(attrsOf(PROPOSAL_INSERT_MARK), review);
  const deleted = inserted ? undefined : pendingOf(attrsOf(PROPOSAL_DELETE_MARK), review);
  return { ...(inserted && { inserted }), ...(deleted && { deleted }) };
}

const KINDS = [
  [PROPOSAL_INSERT_MARK, "insert"],
  [PROPOSAL_DELETE_MARK, "delete"],
] as const;
const MARK_KINDS: ReadonlyMap<string, "insert" | "delete"> = new Map(KINDS);

/**
 * The changes on what a Mind's node holds, its text and the nodes within it, not on the node
 * itself (that is its counterpart's `pending`): each by its id and kind, with its request.
 */
export function changesWithin(element: Y.XmlElement): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (parent: Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
          for (const [mark, kind] of KINDS) {
            const ref = readProposalRef(markValueOf(mark, run.attributes));
            if (ref) found.set(`${ref.id} ${kind}`, ref.request);
          }
        }
      } else if (child instanceof Y.XmlElement) {
        const own = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
        if (own) found.set(`${own.id} ${own.kind}`, own.request);
        visit(child);
      }
    }
  };
  visit(element);
  return found;
}

/** As `changesWithin`, for a node as the import reads it. */
export function importedChangesWithin(node: NodeJSON): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (parent: NodeJSON) => {
    for (const child of parent.content ?? []) {
      for (const mark of child.marks ?? []) {
        const kind = MARK_KINDS.get(mark.type);
        const ref = kind ? readProposalRef(mark.attrs) : null;
        if (kind && ref) found.set(`${ref.id} ${kind}`, ref.request);
      }
      const own = readProposalAttribute(child.attrs?.[PROPOSAL_ATTRIBUTE]);
      if (own) found.set(`${own.id} ${own.kind}`, own.request);
      visit(child);
    }
  };
  visit(node);
  return found;
}

/**
 * A Mind's node as JSON, as the Mind reads it: what a Proposal adds, which
 * isn't the Mind's until it is accepted, is left out (ADR-0003), unless read
 * for review (#107), when only what a change out of date adds is. A row or a
 * cell's change (`rowChange`) is also on the Blocks it holds. `elements`
 * maps each node back to its element, for what reads the Mind's own way
 * (Citations, footnotes).
 */
export function mindJson(
  element: Y.XmlElement,
  elements: Map<NodeJSON, Y.XmlElement>,
  review?: ReviewReading,
  rowChange?: unknown,
  state?: TableColumnState,
  omitGenerated = false,
): NodeJSON | null {
  if (state?.dropped.has(element)) return null;
  const kept = state?.keptUserCells.has(element) === true;
  const own = kept
    ? undefined
    : (state?.inherited.get(element) ?? element.getAttribute(PROPOSAL_ATTRIBUTE));
  const attribute = readProposalAttribute(own);
  if (attribute?.kind === "insert" && !pendingOf(attribute, review)) return null;
  const childState = childTableState(element, review, state);
  const childOmit = omitGenerated || kept;
  const content: NodeJSON[] = [];
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as {
        insert: unknown;
        attributes?: Record<string, unknown>;
      }[]) {
        const attributes = run.attributes ?? {};
        const added = markValueOf(PROPOSAL_INSERT_MARK, attributes);
        if (added !== undefined && !pendingOf(added, review)) continue;
        if (childOmit && (GENERATED_MARK in attributes || KEPT_USER_MARK in attributes)) continue;
        if (typeof run.insert !== "string" || run.insert === "") continue;
        const marks: MarkJSON[] = marksOfRun(attributes).filter(
          (mark) => mark.type !== KEPT_USER_MARK,
        );
        // An outside agent's inert brackets read as written in the file (#352).
        content.push({
          type: "text",
          text: withoutInertBrackets(run.insert),
          ...(marks.length > 0 && { marks }),
        });
      }
    } else if (child instanceof Y.XmlElement) {
      if (childOmit && (element.nodeName === "paragraph" || element.nodeName === "heading"))
        continue;
      const node = mindJson(
        child,
        elements,
        review,
        TABLE_PARTS.has(element.nodeName) ? (own ?? rowChange) : null,
        childState,
        childOmit,
      );
      if (node) content.push(node);
    }
  }
  const finalContent =
    kept && content.some((child) => child.type !== "paragraph" || (child.content?.length ?? 0) > 0)
      ? content.filter((child) => child.type !== "paragraph" || (child.content?.length ?? 0) > 0)
      : content;
  const node: NodeJSON = { type: element.nodeName, attrs: {}, content: finalContent };
  node.attrs = tableNodeAttrs(element, attribute !== null, rowChange, state);
  elements.set(node, element);
  return node;
}

/** What a counterpart is, as the export writes it. */
export type CounterpartKind = "paragraph" | "table" | "kept" | "other";

/** One counterpart: a node and, for one imported from the document, the place of its XML. */
export interface Counterpart {
  node: NodeJSON;
  kind: CounterpartKind;
  /** The place of its XML ("w:p#12"); null for content the document didn't have. */
  key: string | null;
  list: ListPlace | null;
  /** An item's later paragraph: it stands at the item's text, not as an item of its own (#2334). */
  inListText: boolean;
  /** Nesting depth inside `blockquote` containers (0 outside quotations). */
  quoteDepth?: number;
  /** What changes still waiting do to it as a whole, or to what holds it (#107). */
  pending: Pendings;
  /** It is in an Answer from before AI text was marked, which is the AI's as a whole. */
  wholeAi: boolean;
}

/** How counterparts are read: with what changes still waiting do (#107), and inside what. */
interface Within {
  review?: ReviewReading;
  pending: Pendings;
  wholeAi: boolean;
  quoteDepth?: number;
}

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
const PARAGRAPHS = new Set(["paragraph", "heading"]);

/** Whether a kept-as-is Block is a header or a footer: its source names a part, not an element. */
export const isFurniture = (node: NodeJSON): boolean =>
  node.type === WORD_BLOCK_NODE && !readWordAtom(node.attrs ?? {}).source?.includes("#");

/**
 * The counterparts in some Blocks, in order: list items one by one, an Answer's
 * Blocks as if they weren't in one. `keyOf` says where a node's XML is. A
 * header or footer isn't one: it is a part of the package of its own.
 */
export function counterpartsOf(
  blocks: readonly NodeJSON[],
  keyOf: (node: NodeJSON) => string | null,
  review?: ReviewReading,
): Counterpart[] {
  return collect(blocks, keyOf, null, [], {
    ...(review && { review }),
    pending: {},
    wholeAi: false,
  });
}

function collect(
  blocks: readonly NodeJSON[],
  keyOf: (node: NodeJSON) => string | null,
  list: ListPlace | null,
  into: Counterpart[],
  within: Within,
  inListText = false,
): Counterpart[] {
  for (const node of blocks) {
    const inner: Within = {
      ...within,
      pending: { ...within.pending, ...nodePendings(node, within.review) },
    };
    if (LISTS.has(node.type)) {
      const place = listPlaceOf(node, list);
      for (const item of node.content ?? []) {
        const itemWithin: Within = {
          ...inner,
          pending: { ...inner.pending, ...nodePendings(item, within.review) },
        };
        for (const [at, child] of (item.content ?? []).entries()) {
          collect([child], keyOf, place, into, itemWithin, at > 0);
        }
      }
    } else if (node.type === ANSWER_BLOCK) {
      const older = within.review !== undefined && node.attrs?.generatedMarks !== true;
      collect(
        node.content ?? [],
        keyOf,
        list,
        into,
        { ...inner, wholeAi: inner.wholeAi || older },
        inListText,
      );
    } else if (node.type === "blockquote" && blockquoteCarriesWord(node, keyOf)) {
      collect(
        node.content ?? [],
        keyOf,
        list,
        into,
        { ...inner, quoteDepth: (inner.quoteDepth ?? 0) + 1 },
        inListText,
      );
    } else if (node.type === WORD_BLOCK_NODE) {
      if (isFurniture(node)) continue;
      const source = readWordAtom(node.attrs ?? {}).source;
      into.push({
        node,
        kind: "kept",
        key: source,
        list,
        inListText,
        pending: inner.pending,
        wholeAi: false,
      });
    } else {
      const key = keyOf(node);
      const kind: CounterpartKind = PARAGRAPHS.has(node.type)
        ? "paragraph"
        : node.type === "table"
          ? "table"
          : "other";
      into.push({
        node,
        kind,
        key: kind === "other" && node.type !== "blockMath" ? null : key,
        list,
        inListText: inListText && node.type === "paragraph",
        ...(inner.quoteDepth ? { quoteDepth: inner.quoteDepth } : {}),
        pending: inner.pending,
        wholeAi: inner.wholeAi,
      });
    }
  }
  return into;
}

/** True when a quotation carries imported Word blocks/atoms and no calculated figure that needs native note styling. */
function blockquoteCarriesWord(node: NodeJSON, keyOf: (node: NodeJSON) => string | null): boolean {
  let hasWord = false;
  let hasCalc = false;
  const scan = (each: NodeJSON) => {
    if (each.type === CALCULATED_FIGURE_NODE) hasCalc = true;
    if (each.type === WORD_ATOM_NODE || each.type === WORD_BLOCK_NODE || keyOf(each) !== null) {
      hasWord = true;
    }
    for (const child of each.content ?? []) scan(child);
  };
  for (const child of node.content ?? []) scan(child);
  return hasWord && !hasCalc;
}
