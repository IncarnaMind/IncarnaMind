/** What a Reject of a Block the AI adds reads first (#4392). */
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

/** Whether `node` holds words marked as the AI's. */
export function holdsAiWords(node: Y.XmlElement): boolean {
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement && holdsAiWords(child)) return true;
    if (!(child instanceof Y.XmlText)) continue;
    for (const run of child.toDelta() as Run[]) {
      const words = typeof run.insert === "string" && run.insert.trim() !== "";
      if (words && run.attributes?.[GENERATED_MARK] != null) return true;
    }
  }
  return false;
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
