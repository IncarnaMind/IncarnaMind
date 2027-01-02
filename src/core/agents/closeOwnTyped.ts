import * as Y from "yjs";
import { keyedMarkOf, markKeyOf } from "../../shared/markKeys";
import { hasUserContent, pruneInsertedAi } from "../../shared/proposalRollback";
import {
  addOnlyTargets,
  NODE_CHARACTER,
  proposalParts,
  readProposalAttribute,
  readProposalRef,
  recordedTarget,
  removedFromNote,
  resolveProposals,
  TEXT_BLOCKS,
  targetText,
} from "../../shared/proposals";
import { holdsAiWords, keepsTypedWords } from "../../shared/typedWords";
import {
  GENERATED_MARK,
  KEPT_USER_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  type ProposalRef,
} from "../api";
import { setProposal } from "../proposals/write";
import { matchesOwnProposal, type OwnProposals } from "./reviseProposal";

const ADD_ONLY = addOnlyTargets();

interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

/** A Block this run's own change adds, opened (`openOwn`), with the Proposal that adds it. */
export interface Opened {
  element: Y.XmlElement;
  proposal: ProposalAttribute;
  /** Whether the Block held User-typed words before this write began (`holdsKeptUserWords`). */
  hadUserWords?: boolean;
}

/** Whether an opened `insert` Block holds User-typed words that Reject keeps. */
export function holdsKeptUserWords(element: Y.XmlElement, proposal: ProposalAttribute): boolean {
  return (
    keepsTypedWords(proposal, ADD_ONLY, () => holdsAiWords(element)) && hasUserContent(element)
  );
}

/**
 * Opens the Blocks this run's own changes add, so a later change of the same run writes in them as
 * in the Note's own text: their Proposals come off, for `closeOwn` to put back. What a change adds
 * inside a paragraph's words, a Citation among them, stays as it is, for `takeBackOwnIn`: opened,
 * it would count among the paragraph's own, and a handle would keep another than the one read.
 */
export function openOwn(blocks: Y.XmlFragment, own: OwnProposals): Opened[] {
  const opened: Opened[] = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal?.kind === "insert" && matchesOwnProposal(proposal, own)) {
        opened.push({
          element: child,
          proposal,
          hadUserWords: holdsKeptUserWords(child, proposal),
        });
        child.removeAttribute(PROPOSAL_ATTRIBUTE);
      }
      if (!TEXT_BLOCKS.has(child.nodeName)) visit(child);
    }
  };
  visit(blocks);
  return opened;
}

/**
 * Puts what Proposal `id` takes out with it into `into`: a Block that change put new Blocks in the
 * place of, when a later change takes those out or puts others there, goes with the later one.
 */
function movedTakingOut(
  blocks: Y.XmlFragment,
  id: string,
  into: ProposalAttribute,
  keep: (child: Y.XmlElement) => boolean,
): void {
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal?.kind === "delete" && proposal.id === id) {
        if (!keep(child)) {
          setProposal(child, { ...proposal, id: into.id, request: into.request });
        }
        continue;
      }
      if (!TEXT_BLOCKS.has(child.nodeName)) visit(child);
    }
  };
  visit(blocks);
}

function retargetDeletedBlocks(parent: Y.XmlFragment | Y.XmlElement, id: string): void {
  const deleted: Y.XmlElement[] = [];
  let combined = "";
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
    if (attr?.kind !== "delete" || attr.id !== id) continue;
    deleted.push(child);
    combined += targetText(child);
  }
  if (deleted.length === 0) return;
  const target = recordedTarget(combined);
  for (const child of deleted) {
    const attr = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
    if (attr) setProposal(child, { ...attr, target });
  }
}

function preserveDeletedInsert(
  parent: Y.XmlFragment | Y.XmlElement,
  element: Y.XmlElement,
  now: ProposalAttribute,
): void {
  pruneInsertedAi(element, () => false, readProposalRef);
  setProposal(element, now);
  retargetDeletedBlocks(parent, now.id);
}

function collectXmlTexts(element: Y.XmlElement, out: Y.XmlText[]): void {
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) out.push(child);
    else if (child instanceof Y.XmlElement) collectXmlTexts(child, out);
  }
}

function hasDeletedUserWords(texts: readonly Y.XmlText[], inside: ReadonlySet<string>): boolean {
  for (const text of texts) {
    for (const run of text.toDelta() as Run[]) {
      if (run.attributes?.[GENERATED_MARK] != null || run.attributes?.[KEPT_USER_MARK] != null)
        continue;
      for (const [key, value] of Object.entries(run.attributes ?? {})) {
        if (keyedMarkOf(key) !== PROPOSAL_DELETE_MARK) continue;
        const ref = readProposalRef(value);
        if (ref && inside.has(ref.id)) return true;
      }
    }
  }
  return false;
}

function preserveInlineInsert(
  element: Y.XmlElement,
  inside: ReadonlySet<string>,
  request: string,
  newId: () => string,
): boolean {
  const texts: Y.XmlText[] = [];
  collectXmlTexts(element, texts);
  if (!hasDeletedUserWords(texts, inside)) return false;

  let keptRef: ProposalRef | null = null;
  let keptKey: string | null = null;

  for (const text of texts) {
    const edits: { at: number; length: number; kind: "delete" | "mark" }[] = [];
    let at = 0;
    for (const run of text.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      if (run.attributes?.[GENERATED_MARK] != null || run.attributes?.[KEPT_USER_MARK] != null) {
        let deleted = false;
        let inserted = false;
        for (const [key, value] of Object.entries(run.attributes)) {
          const mark = keyedMarkOf(key);
          const ref = readProposalRef(value);
          if (!ref || !inside.has(ref.id)) continue;
          if (mark === PROPOSAL_DELETE_MARK) deleted = true;
          if (mark === PROPOSAL_INSERT_MARK) inserted = true;
        }
        if (deleted) edits.push({ at, length, kind: "delete" });
        else if (!inserted) edits.push({ at, length, kind: "mark" });
      }
      at += length;
    }
    for (const edit of edits.reverse()) {
      if (edit.kind === "delete") {
        text.delete(edit.at, edit.length);
      } else {
        keptRef ??= { id: newId(), request, target: recordedTarget("") };
        keptKey ??= markKeyOf(PROPOSAL_INSERT_MARK, keptRef.id);
        text.format(edit.at, edit.length, { [keptKey]: keptRef });
      }
    }
  }

  const removedById = new Map<string, string>();
  for (const text of texts) {
    for (const run of text.toDelta() as Run[]) {
      const chunk = typeof run.insert === "string" ? run.insert : NODE_CHARACTER;
      for (const [key, value] of Object.entries(run.attributes ?? {})) {
        if (keyedMarkOf(key) !== PROPOSAL_DELETE_MARK) continue;
        const ref = readProposalRef(value);
        if (ref && inside.has(ref.id)) {
          removedById.set(ref.id, `${removedById.get(ref.id) ?? ""}${chunk}`);
        }
      }
    }
  }

  for (const text of texts) {
    const retargets: { at: number; length: number; attrs: Record<string, ProposalRef> }[] = [];
    let at = 0;
    for (const run of text.toDelta() as Run[]) {
      const length = typeof run.insert === "string" ? run.insert.length : 1;
      const attrs: Record<string, ProposalRef> = {};
      for (const [key, value] of Object.entries(run.attributes ?? {})) {
        const mark = keyedMarkOf(key);
        if (mark !== PROPOSAL_DELETE_MARK && mark !== PROPOSAL_INSERT_MARK) continue;
        const ref = readProposalRef(value);
        if (!ref || !inside.has(ref.id)) continue;
        const target = recordedTarget(removedById.get(ref.id) ?? "");
        if (ref.target !== target) attrs[key] = { ...ref, target };
      }
      if (Object.keys(attrs).length > 0) retargets.push({ at, length, attrs });
      at += length;
    }
    for (const edit of retargets) text.format(edit.at, edit.length, edit.attrs);
  }

  return true;
}

/**
 * Closes what `openOwn` opened, once `request` has written there: a Block it takes out goes when
 * it holds only AI words, and stays with User-typed words marked for deletion when the User typed
 * in it; one it took over is its own (`writeTableRows`); every other takes what it wrote in it
 * alone (leaving User-typed words intact), or with `reject` drops it, and waits again, whole, as
 * the earlier change that adds it. With `reject`, what `takeOver` took back waits again too.
 */
export function closeOwn(
  blocks: Y.XmlFragment,
  opened: readonly Opened[],
  request: string,
  outcome: "accept" | "reject",
  takenBack: readonly Opened[],
  newId: () => string,
): void {
  if (outcome === "reject") {
    for (const { element, proposal } of takenBack) {
      if (!removedFromNote(element)) setProposal(element, proposal);
    }
  }
  const partsIn = (root: Y.XmlFragment | Y.XmlElement) => {
    const counts = new Map<string, number>();
    for (const ref of proposalParts(root)) {
      if (ref.request === request) counts.set(ref.id, (counts.get(ref.id) ?? 0) + 1);
    }
    return counts;
  };
  let parts: Map<string, number> | null = null;
  for (const { element, proposal, hadUserWords } of opened) {
    if (removedFromNote(element)) continue;
    const now = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
    const parent = element.parent;
    const keepsUser = outcome === "accept" && hadUserWords === true;
    if (
      outcome === "accept" &&
      now?.kind === "delete" &&
      now.request === request &&
      (parent instanceof Y.XmlElement || parent instanceof Y.XmlFragment)
    ) {
      movedTakingOut(blocks, proposal.id, now, (child) => {
        if (keepsUser && child.nextSibling !== element) return true;
        const next = child.nextSibling;
        return (
          next instanceof Y.XmlElement &&
          next !== element &&
          opened.some(
            ({ element: other, proposal: otherProp }) =>
              other === next &&
              otherProp.id === proposal.id &&
              !removedFromNote(other) &&
              readProposalAttribute(other.getAttribute(PROPOSAL_ATTRIBUTE))?.kind !== "delete",
          )
        );
      });
      if (keepsUser) {
        preserveDeletedInsert(parent, element, now);
      } else {
        parent.delete(parent.toArray().indexOf(element), 1);
      }
      parts = null;
      continue;
    }
    if (outcome === "accept" && now?.kind === "insert" && now.request === request) continue;
    parts ??= partsIn(blocks);
    const all = parts;
    const inside = new Set(
      [...partsIn(element)].flatMap(([id, count]) => (all.get(id) === count ? [id] : [])),
    );
    if (inside.size > 0) {
      if (keepsUser && preserveInlineInsert(element, inside, request, newId)) {
        parts = null;
        continue;
      }
      resolveProposals(blocks, (ref) => inside.has(ref.id), outcome);
      parts = null;
    }
    setProposal(element, proposal);
  }
}
