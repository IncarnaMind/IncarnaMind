/**
 * Writing Proposals into a Mind the User has edited since the model read it.
 * They are written into a copy of the Mind as the model read it, and what
 * that copy changed is merged into the Mind as Yjs merges two devices' edits:
 * the User's edits stay theirs, and a Proposal whose text they changed
 * arrives out of date (`outOfDateProposals` in src/shared/proposals.ts).
 * Merged, the changes may add Proposals and nothing else: the User's Blocks
 * (`usersBlocks`) must read as they do now, or nothing is merged.
 */
import * as Y from "yjs";
import { hasMarkIn, markValueOf } from "../../shared/markKeys";
import {
  addOnlyTargets,
  INLINE_NODES,
  NODE_CHARACTER,
  readProposalAttribute,
  readProposalRef,
} from "../../shared/proposals";
import { holdsAiWords, keepsTypedWords } from "../../shared/typedWords";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  KEPT_USER_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../api";

interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

/** A copy of a Mind's document, from its whole state (`MindContent.state`). */
export function docOf(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

type Child = Y.XmlElement | Y.XmlText | Y.XmlHook;

const ADD_ONLY = addOnlyTargets();

/** Matches `resolveProposalText`: unmarked runs inside `proposalInsert` are User words kept on reject. */
function isProposedInsertRun(attributes: Record<string, unknown> | undefined): boolean {
  if (!hasMarkIn(PROPOSAL_INSERT_MARK, attributes)) return false;
  if (attributes?.[GENERATED_MARK] != null || attributes?.[KEPT_USER_MARK] != null) return true;
  return (
    readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, attributes))?.id.startsWith(
      WORD_CHANGE_ID,
    ) === true
  );
}

/** The User's text of these nodes, side by side. */
function readingOf(nodes: readonly Child[], inInsert = false): string {
  let text = "";
  for (const child of nodes) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as Run[]) {
        if (
          inInsert
            ? run.attributes?.[GENERATED_MARK] != null ||
              run.attributes?.[KEPT_USER_MARK] != null ||
              isProposedInsertRun(run.attributes)
            : isProposedInsertRun(run.attributes)
        )
          continue;
        text += typeof run.insert === "string" ? run.insert : NODE_CHARACTER;
      }
    } else if (child instanceof Y.XmlElement) {
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal?.kind === "insert") {
        if (
          INLINE_NODES.has(child.nodeName) ||
          !keepsTypedWords(proposal, ADD_ONLY, () => holdsAiWords(child))
        )
          continue;
        const inside = readingOf(child.toArray(), true);
        if (inside !== "") text += `<${child.nodeName}>${inside}</${child.nodeName}>`;
        continue;
      }
      if (INLINE_NODES.has(child.nodeName)) {
        if (!inInsert) text += NODE_CHARACTER;
        continue;
      }
      const inside = readingOf(child.toArray(), inInsert);
      if (inside !== "") text += `<${child.nodeName}>${inside}</${child.nodeName}>`;
    }
  }
  return text;
}

/**
 * The User's text of every top-level Block, with the Block's id: without what Proposals add,
 * which isn't in the Note yet (except words the User typed inside an AI-added Block that Reject
 * keeps), and with what they remove, an inline node as one character. Accepted text is theirs,
 * whoever wrote it. A Block with no text counts too, a picture or a chart (#2814): only an empty
 * line holds none of their words for a change to take.
 */
export function usersBlocks(blocks: Y.XmlFragment): { id: string | null; text: string }[] {
  return blocks.toArray().flatMap((child) => {
    if (child instanceof Y.XmlElement) {
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal?.kind === "insert") {
        const text = readingOf([child]);
        if (text === "") return [];
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        return [{ id: typeof id === "string" ? id : null, text }];
      }
      const text = readingOf([child]);
      if (text === "" && child.nodeName === "paragraph") return [];
      const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
      return [{ id: typeof id === "string" ? id : null, text }];
    }
    const text = readingOf([child]);
    return text === "" ? [] : [{ id: null, text }];
  });
}

/**
 * What `fork`, a copy of the Mind made from `base`, has changed since, as an
 * update to apply to the Mind as it is now (`now`, its whole state); or null
 * when, merged there, it would change the User's text and not only add
 * Proposals (as when text was split around words the User typed meanwhile).
 */
export function forkChanges(base: Uint8Array, fork: Y.Doc, now: Uint8Array): Uint8Array | null {
  const update = Y.encodeStateAsUpdate(fork, Y.encodeStateVectorFromUpdate(base));
  const merged = docOf(now);
  try {
    const blocks = merged.getXmlFragment(MIND_CONTENT_FIELD);
    const before = JSON.stringify(usersBlocks(blocks));
    Y.applyUpdate(merged, update);
    return JSON.stringify(usersBlocks(blocks)) === before ? update : null;
  } finally {
    merged.destroy();
  }
}
