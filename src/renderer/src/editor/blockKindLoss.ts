import type { NodeType, Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  CLAIM_CHECK_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../../../core/api";
import { INLINE_CODE_MARK } from "../../../shared/aiText";
import { readProposalAttribute } from "../../../shared/proposals";

/**
 * Marks that may be dropped when a Block's text moves into a kind that doesn't hold them
 * (for example, turning a paragraph into a code Block, or joining one into it): visual
 * formatting and a sentence's check mark, never comments, waiting changes, AI provenance,
 * or links whose visible words differ from their address.
 */
export const DISCARDABLE_BLOCK_MARKS: ReadonlySet<string> = new Set([
  "bold",
  "italic",
  "underline",
  "strike",
  "highlight",
  INLINE_CODE_MARK,
  SUPERSCRIPT_MARK,
  SUBSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
  CLAIM_CHECK_MARK,
]);

const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:/i;
const AUTHORITY_URL = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i;

function normalizeAddress(raw: string): string {
  const s = raw.trim();
  if (/^mailto:/i.test(s)) {
    const rest = s.slice(7);
    const q = rest.indexOf("?");
    const addr = q === -1 ? rest : rest.slice(0, q);
    const query = q === -1 ? "" : rest.slice(q);
    const at = addr.indexOf("@");
    if (at === -1) return `mailto:${addr}${query}`;
    return `mailto:${addr.slice(0, at)}@${addr.slice(at + 1).toLowerCase()}${query}`;
  }
  const match = AUTHORITY_URL.exec(s);
  if (!match) {
    const colon = s.indexOf(":");
    return colon === -1 ? s : `${s.slice(0, colon).toLowerCase()}${s.slice(colon)}`;
  }
  const scheme = (match[1] ?? "").toLowerCase();
  const authority = match[2] ?? "";
  const at = authority.lastIndexOf("@");
  const normAuth =
    at === -1
      ? authority.toLowerCase()
      : `${authority.slice(0, at + 1)}${authority.slice(at + 1).toLowerCase()}`;
  const tail = match[3] ?? "";
  // Drop a closing slash only when there is no path (`/` alone, never `/a/`).
  const normTail = tail === "/" ? "" : tail;
  return `${scheme}://${normAuth}${normTail}`;
}

function linkMatchesText(href: unknown, text: string): boolean {
  if (typeof href !== "string") return false;
  const shown = text.trim();
  const target = href.trim();
  if (shown === "" || target === "") return false;
  const normTarget = normalizeAddress(target);
  if (SCHEME_PREFIX.test(shown)) return normalizeAddress(shown) === normTarget;
  return (
    normalizeAddress(`https://${shown}`) === normTarget ||
    normalizeAddress(`http://${shown}`) === normTarget ||
    normalizeAddress(`mailto:${shown}`) === normTarget
  );
}

export type BlockLoss =
  | { readonly kind: "node"; readonly name: string }
  | { readonly kind: "mark"; readonly name: string }
  | { readonly kind: "attribute"; readonly name: string };

function allowsProposals(targetType: NodeType): boolean {
  const { marks } = targetType.schema;
  const del = marks[PROPOSAL_DELETE_MARK];
  const ins = marks[PROPOSAL_INSERT_MARK];
  return (!del || targetType.allowsMarkType(del)) && (!ins || targetType.allowsMarkType(ins));
}

function canKeepChild(child: ProseMirrorNode, targetType: NodeType): boolean {
  if (targetType.contentMatch.matchType(child.type) !== null) return true;
  const { schema } = targetType;
  return (
    child.type === schema.linebreakReplacement &&
    targetType.whitespace === "pre" &&
    schema.nodes.text !== undefined &&
    targetType.contentMatch.matchType(schema.nodes.text) !== null
  );
}

/**
 * What `block` would lose if turned into or joined into a Block of kind `targetType`,
 * read from the schema's allowed content and marks. Marks in `DISCARDABLE_BLOCK_MARKS`
 * and line breaks that become `"\n"` in preformatted text aren't losses.
 */
export function blockLossesAs(block: ProseMirrorNode, targetType: NodeType): readonly BlockLoss[] {
  const losses: BlockLoss[] = [];
  const seen = new Set<string>();
  const add = (loss: BlockLoss) => {
    const key = `${loss.kind}:${loss.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    losses.push(loss);
  };
  const targetAllowsProposals = allowsProposals(targetType);
  if (!targetAllowsProposals && readProposalAttribute(block.attrs[PROPOSAL_ATTRIBUTE])) {
    add({ kind: "attribute", name: PROPOSAL_ATTRIBUTE });
  }
  if (!block.isTextblock) {
    add({ kind: "node", name: block.type.name });
    return losses;
  }
  let linkRun: { href: unknown; text: string } | null = null;
  const flushLinkRun = () => {
    if (!linkRun) return;
    if (!linkMatchesText(linkRun.href, linkRun.text)) {
      add({ kind: "mark", name: "link" });
    }
    linkRun = null;
  };
  block.forEach((child) => {
    if (!targetAllowsProposals && readProposalAttribute(child.attrs[PROPOSAL_ATTRIBUTE])) {
      add({ kind: "attribute", name: PROPOSAL_ATTRIBUTE });
    }
    if (!canKeepChild(child, targetType)) {
      add({ kind: "node", name: child.type.name });
    }
    let childLinkHref: unknown;
    let hasDisallowedLink = false;
    for (const mark of child.marks) {
      if (targetType.allowsMarkType(mark.type) || DISCARDABLE_BLOCK_MARKS.has(mark.type.name)) {
        continue;
      }
      if (mark.type.name === "link") {
        hasDisallowedLink = true;
        childLinkHref = mark.attrs.href;
        continue;
      }
      add({ kind: "mark", name: mark.type.name });
    }
    if (hasDisallowedLink && child.isText) {
      if (linkRun && linkRun.href === childLinkHref) {
        linkRun.text += child.text ?? "";
      } else {
        flushLinkRun();
        linkRun = { href: childLinkHref, text: child.text ?? "" };
      }
    } else {
      flushLinkRun();
      if (hasDisallowedLink) add({ kind: "mark", name: "link" });
    }
  });
  flushLinkRun();
  return losses;
}

/**
 * What the Blocks touched by `[from, to]` in `doc` would lose as `targetType`,
 * including a waiting change attribute carried on an enclosing container Block.
 */
export function rangeLossesAs(
  doc: ProseMirrorNode,
  from: number,
  to: number,
  targetType: NodeType,
): readonly BlockLoss[] {
  const losses: BlockLoss[] = [];
  const seen = new Set<string>();
  const add = (loss: BlockLoss) => {
    const key = `${loss.kind}:${loss.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    losses.push(loss);
  };
  const targetAllowsProposals = allowsProposals(targetType);
  let foundTextblock = false;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      foundTextblock = true;
      for (const loss of blockLossesAs(node, targetType)) add(loss);
      if (!targetAllowsProposals) {
        const $at = doc.resolve(pos + 1);
        for (let d = $at.depth - 1; d >= 1; d--) {
          if (readProposalAttribute($at.node(d).attrs[PROPOSAL_ATTRIBUTE])) {
            add({ kind: "attribute", name: PROPOSAL_ATTRIBUTE });
            break;
          }
        }
      }
      return false;
    }
    if (node.isLeaf && node.isBlock) {
      for (const loss of blockLossesAs(node, targetType)) add(loss);
      return false;
    }
    return true;
  });
  if (!foundTextblock && losses.length === 0) {
    const at = doc.nodeAt(from);
    if (at && !at.isTextblock) {
      for (const loss of blockLossesAs(at, targetType)) add(loss);
    }
  }
  return losses;
}

/** What the current selection's Blocks in `state` would lose as `targetType`. */
export function selectionLossesAs(state: EditorState, targetType: NodeType): readonly BlockLoss[] {
  const losses: BlockLoss[] = [];
  const seen = new Set<string>();
  for (const { $from, $to } of state.selection.ranges) {
    for (const loss of rangeLossesAs(state.doc, $from.pos, $to.pos, targetType)) {
      const key = `${loss.kind}:${loss.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      losses.push(loss);
    }
  }
  return losses;
}
