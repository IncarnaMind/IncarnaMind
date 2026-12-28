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
import { readTextColor, readTextFont, readTextSize } from "../../../shared/paragraphFormat";
import { readProposalAttribute, readProposalRef, TABLE_PARTS } from "../../../shared/proposals";
import { readWordAtom } from "../../../shared/wordFiles";
import { marksOfRun } from "../../answers/blocks";
import { childTableState, tableNodeAttrs } from "../wordTableChanges";
import { type ListPlace, listPlaceOf } from "./lists";

export type { ListPlace };

import {
  ANSWER_BLOCK,
  COMMENT_MARK,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_BLOCK_NODE,
} from "../../api";
import { type Pendings, pendingOf, type ReviewReading } from "../../mindText";

/** The formatting of text the export writes: the editor's marks, and its link. */
export interface TextMarks {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  highlight: boolean;
  code: boolean;
  link: string | null;
  color: string | null;
  font: string | null;
  size: number | null;
  vertical: "superscript" | "subscript" | null;
  /** The comments the text is on (#328), by the records' ids; not a format, so a change to them rewrites no run. */
  comments: readonly string[];
}

export const NO_MARKS: TextMarks = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  highlight: false,
  code: false,
  link: null,
  color: null,
  font: null,
  size: null,
  vertical: null,
  comments: [],
};

export function marksOf(marks: readonly MarkJSON[] | undefined): TextMarks {
  const has = (type: string) => marks?.some((mark) => mark.type === type) ?? false;
  const attribute = (type: string, name: string) =>
    marks?.find((mark) => mark.type === type)?.attrs?.[name];
  const link = attribute("link", "href");
  return {
    bold: has("bold"),
    italic: has("italic"),
    underline: has("underline"),
    strike: has("strike"),
    highlight: has("highlight"),
    code: has("code"),
    link: typeof link === "string" && link !== "" ? link : null,
    color: readTextColor(attribute(TEXT_COLOR_MARK, "color")),
    font: readTextFont(attribute(TEXT_FONT_MARK, "family")),
    size: readTextSize(attribute(TEXT_SIZE_MARK, "size")),
    vertical: has(SUPERSCRIPT_MARK) ? "superscript" : has(SUBSCRIPT_MARK) ? "subscript" : null,
    comments: (marks ?? []).flatMap((mark) => {
      const id = mark.type === COMMENT_MARK ? mark.attrs?.id : null;
      return typeof id === "string" && id !== "" ? [id] : [];
    }),
  };
}

export const sameMarks = (a: TextMarks, b: TextMarks): boolean =>
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.underline === b.underline &&
  a.strike === b.strike &&
  a.highlight === b.highlight &&
  a.code === b.code &&
  a.link === b.link &&
  a.color === b.color &&
  a.font === b.font &&
  a.size === b.size &&
  a.vertical === b.vertical;

/** Text's marks with the file's colour, font, size and raise where they have none. */
export const withFileFormat = (marks: TextMarks, file: TextMarks): TextMarks => ({
  ...marks,
  color: marks.color ?? file.color,
  font: marks.font ?? file.font,
  size: marks.size ?? file.size,
  vertical: marks.vertical ?? file.vertical,
});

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
  const emptied = state?.emptiedCells.has(element) === true;
  const kept = state?.keptUserCells.has(element) === true || emptied;
  const own = kept
    ? undefined
    : (state?.inherited.get(element) ?? element.getAttribute(PROPOSAL_ATTRIBUTE));
  const attribute = readProposalAttribute(own);
  if (attribute?.kind === "insert" && !pendingOf(attribute, review)) return null;
  const childState = childTableState(element, review, state);
  const childOmit = omitGenerated || kept;
  const content: NodeJSON[] = emptied ? [{ type: "paragraph", attrs: {}, content: [] }] : [];
  for (const child of emptied ? [] : element.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as {
        insert: unknown;
        attributes?: Record<string, unknown>;
      }[]) {
        const attributes = run.attributes ?? {};
        const added = markValueOf(PROPOSAL_INSERT_MARK, attributes);
        if (added !== undefined && !pendingOf(added, review)) continue;
        if (childOmit && GENERATED_MARK in attributes) continue;
        if (typeof run.insert !== "string" || run.insert === "") continue;
        const marks: MarkJSON[] = marksOfRun(attributes);
        // An outside agent's inert brackets read as written in the file (#352).
        content.push({
          type: "text",
          text: withoutInertBrackets(run.insert),
          ...(marks.length > 0 && { marks }),
        });
      }
    } else if (child instanceof Y.XmlElement) {
      const inRow = TABLE_PARTS.has(element.nodeName);
      const node = mindJson(
        child,
        elements,
        review,
        inRow ? (own ?? rowChange) : null,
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
        pending: inner.pending,
        wholeAi: inner.wholeAi,
      });
    }
  }
  return into;
}
