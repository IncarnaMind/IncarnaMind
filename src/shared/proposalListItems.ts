/**
 * The items the User starts in a list the AI adds whole (#4392). A paragraph the User starts
 * beside the AI's is a Block of its own and stays when the AI's is rejected; an item is not, so
 * without this it would go with the list.
 */
import * as Y from "yjs";
import {
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  type ProposalAttribute,
  type ProposalRef,
} from "../core/api";
import { markValueOf } from "./markKeys";

type Run = { insert: unknown; attributes?: Record<string, unknown> };

const LISTS: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);

/** Whether `node` holds words of the AI's, and words of anyone else's. */
function wordsIn(node: Y.XmlElement): { ai: boolean; others: boolean } {
  const found = { ai: false, others: false };
  const visit = (element: Y.XmlElement) => {
    for (const child of element.toArray()) {
      if (child instanceof Y.XmlElement) visit(child);
      if (!(child instanceof Y.XmlText)) continue;
      for (const run of child.toDelta() as Run[]) {
        if (typeof run.insert !== "string" || run.insert.trim() === "") continue;
        if (run.attributes?.[GENERATED_MARK] != null) found.ai = true;
        else found.others = true;
      }
    }
  };
  visit(node);
  return found;
}

/** The requests with a change waiting that takes something out: a Block, or words. */
export function removingRequests(
  blocks: Y.XmlFragment,
  readRef: (value: unknown) => ProposalRef | null,
  readAttribute: (value: unknown) => ProposalAttribute | null,
): Set<string> {
  const requests = new Set<string>();
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as Run[]) {
          const ref = readRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes));
          if (ref) requests.add(ref.request);
        }
      } else if (child instanceof Y.XmlElement) {
        const attribute = readAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
        if (attribute?.kind === "delete") requests.add(attribute.request);
        visit(child);
      }
    }
  };
  visit(blocks);
  return requests;
}

/**
 * Takes the AI's items out of a rejected list it added, keeping those the User started in it by
 * Enter or a paste: items with words and none of them the AI's. Only a list that replaces
 * nothing and still holds the AI's words elsewhere keeps any. A list written over the User's
 * text, or with no words marked as the AI's (a Word file's change, or a Note from before the AI's
 * words were marked), goes whole. Returns whether any stayed; the list is then the User's.
 */
export function keepUsersItems(list: Y.XmlElement, replaces: boolean): boolean {
  if (!LISTS.has(list.nodeName) || replaces) return false;
  const items = list.toArray();
  const words = items.map((item) =>
    item instanceof Y.XmlElement ? wordsIn(item) : { ai: false, others: false },
  );
  const theirs = words.map((each) => each.others && !each.ai);
  if (!theirs.includes(true) || !words.some((each) => each.ai)) return false;
  for (let index = items.length - 1; index >= 0; index--) {
    if (!theirs[index]) list.delete(index, 1);
  }
  list.removeAttribute(PROPOSAL_ATTRIBUTE);
  return true;
}
