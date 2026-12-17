/** What a Reject of a Block the AI adds reads before any decision (#4392). */
import * as Y from "yjs";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  type ProposalAttribute,
  type ProposalRef,
} from "../core/api";
import { markValueOf } from "./markKeys";

type Run = { insert: unknown; attributes?: Record<string, unknown> };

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
