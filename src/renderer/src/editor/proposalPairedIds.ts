/**
 * Shared proposal-pair awareness for Citation and UniqueID duplicate-ID checks:
 * when a waiting replacement keeps the same Citation or Footnote ID in both the `delete` and
 * `insert` halves of the same Proposal request, those two halves represent one logical item
 * until the User decides — neither half should be rewritten to a new UUID on reopen, Reject,
 * Accept, or unrelated edits, while pasted copies outside the pair still get fresh IDs.
 */
import type { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { AttrStep, ReplaceAroundStep, ReplaceStep, type Step } from "@tiptap/pm/transform";
import { BLOCK_ID_ATTRIBUTE, PROPOSAL_ATTRIBUTE } from "../../../core/api";
import { readProposalAttribute } from "../../../shared/proposals";

export interface ProposalSide {
  readonly kind: "delete" | "insert";
  readonly request: string;
}

/** The waiting Proposal side (`delete` or `insert`) governing the node at `pos`, or null. */
export function proposalSideAt(
  doc: ProseMirrorNode,
  pos: number,
  node: ProseMirrorNode,
): ProposalSide | null {
  const own = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
  if (own) return { kind: own.kind, request: own.request };
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 1; depth--) {
    const ancestor = readProposalAttribute($pos.node(depth).attrs[PROPOSAL_ATTRIBUTE]);
    if (ancestor) return { kind: ancestor.kind, request: ancestor.request };
  }
  return null;
}

/**
 * Returns the document positions of nodes whose `attrName` ID is legitimately shared solely
 * between one `delete` half and one `insert` half of the same waiting Proposal request.
 */
export function pairedProposalPositions(
  doc: ProseMirrorNode,
  types: ReadonlySet<string>,
  attrName = BLOCK_ID_ATTRIBUTE,
): Set<number> {
  const byId = new Map<string, { pos: number; side: ProposalSide | null }[]>();
  doc.descendants((node, pos) => {
    if (!types.has(node.type.name)) return true;
    const id = node.attrs[attrName];
    if (typeof id !== "string" || id === "") return true;
    const list = byId.get(id) ?? [];
    list.push({ pos, side: proposalSideAt(doc, pos, node) });
    byId.set(id, list);
    return true;
  });

  const paired = new Set<number>();
  for (const entries of byId.values()) {
    if (entries.length < 2) continue;
    const deletesByReq = new Map<string, number[]>();
    const insertsByReq = new Map<string, number[]>();
    for (const entry of entries) {
      if (!entry.side) continue;
      const target = entry.side.kind === "delete" ? deletesByReq : insertsByReq;
      const list = target.get(entry.side.request) ?? [];
      list.push(entry.pos);
      target.set(entry.side.request, list);
    }
    for (const [req, delPositions] of deletesByReq) {
      const insPositions = insertsByReq.get(req);
      if (delPositions.length === 1 && insPositions?.length === 1) {
        paired.add(delPositions[0] as number);
        paired.add(insPositions[0] as number);
      }
    }
  }
  return paired;
}

function pairedIdRewritePos(
  step: Step,
  doc: ProseMirrorNode,
  paired: ReadonlySet<number>,
  attrName: string,
): number | null {
  if (step instanceof AttrStep && step.attr === attrName && paired.has(step.pos)) {
    const existing = doc.nodeAt(step.pos)?.attrs[attrName];
    return typeof existing === "string" && existing !== "" ? step.pos : null;
  }
  if (step instanceof ReplaceAroundStep && paired.has(step.from)) {
    const oldNode = doc.nodeAt(step.from);
    const replacement = step.slice.content.firstChild;
    if (
      oldNode &&
      replacement &&
      oldNode.type === replacement.type &&
      typeof oldNode.attrs[attrName] === "string" &&
      oldNode.attrs[attrName] !== "" &&
      replacement.attrs[attrName] !== oldNode.attrs[attrName]
    ) {
      return step.from;
    }
  }
  if (step instanceof ReplaceStep && paired.has(step.from)) {
    const oldNode = doc.nodeAt(step.from);
    const replacement = step.slice.content.childCount === 1 ? step.slice.content.firstChild : null;
    if (
      oldNode &&
      replacement &&
      step.to === step.from + oldNode.nodeSize &&
      oldNode.type === replacement.type &&
      typeof oldNode.attrs[attrName] === "string" &&
      oldNode.attrs[attrName] !== "" &&
      replacement.attrs[attrName] !== oldNode.attrs[attrName]
    ) {
      return step.from;
    }
  }
  return null;
}

/**
 * Wraps Tiptap's `UniqueID` extension so duplicate IDs belonging to a waiting `(delete, insert)`
 * Proposal pair (same request) are preserved across initial sync, reopen, and local edits, while
 * null IDs and genuine duplicate copies (e.g. paste) still receive fresh UUIDs.
 */
export function withProposalPairedUniqueId<T extends Extension>(
  uniqueIdExtension: T,
  types: readonly string[],
  attrName = BLOCK_ID_ATTRIBUTE,
): T {
  const typeSet = new Set(types);
  return uniqueIdExtension.extend({
    addProseMirrorPlugins() {
      const basePlugins = this.parent?.() ?? [];
      return basePlugins.map((plugin) => {
        const origAppend = plugin.spec.appendTransaction;
        if (!origAppend) return plugin;
        return new Plugin({
          ...plugin.spec,
          appendTransaction(transactions, oldState, newState) {
            const baseTr = origAppend.call(this, transactions, oldState, newState);
            if (!baseTr?.docChanged) return baseTr;
            const paired = pairedProposalPositions(newState.doc, typeSet, attrName);
            if (paired.size === 0) return baseTr;

            let filtered: Transaction | null = null;
            let skippedAny = false;
            for (const step of baseTr.steps) {
              if (pairedIdRewritePos(step, newState.doc, paired, attrName) !== null) {
                skippedAny = true;
                continue;
              }
              filtered ??= newState.tr;
              filtered.step(step);
            }
            if (!skippedAny) return baseTr;
            if (!filtered || filtered.steps.length === 0) return null;
            if (baseTr.storedMarksSet) filtered.setStoredMarks(baseTr.storedMarks);
            if (baseTr.getMeta("__uniqueIDTransaction")) {
              filtered.setMeta("__uniqueIDTransaction", true);
            }
            if (baseTr.getMeta("addToHistory") === false) {
              filtered.setMeta("addToHistory", false);
            }
            return filtered;
          },
        });
      });
    },
  }) as T;
}
