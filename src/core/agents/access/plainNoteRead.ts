import * as Y from "yjs";
import { turnWaits } from "../../../shared/askedChanges";
import { pendingProposals, proposalRequestOf, resolveProposals } from "../../../shared/proposals";
import { MIND_CONTENT_FIELD } from "../../api";
import type { Footnote } from "../../mindText";
import type { CallHears } from "../askedChecks";
import type { AccessStage4 } from "./base";
import type { AgentAccessDeps } from "./deps";

export type MindMarkdown = (
  mindId: string,
  footnote: (attributes: Record<string, unknown>) => Footnote,
  appliedRequests?: ReadonlySet<string>,
) => string;

export function plainReadChanges(
  mindId: string,
  grant: AccessStage4["grant"],
  hears: CallHears | null,
  read: AgentAccessDeps["mindBlocks"],
) {
  const requests =
    grant?.kind === "conversation" && grant.front.mindId === mindId && hears?.applies?.() !== false
      ? hears?.own
      : undefined;
  return read(mindId, (blocks) => {
    const shown =
      requests && blocks.doc && !turnWaits(blocks.doc, requests, mindId) ? requests : undefined;
    return {
      shown,
      waiting: pendingProposals(blocks).some(
        (ref) =>
          !shown?.has(ref.request) &&
          (!blocks.doc || proposalRequestOf(blocks.doc, ref.request)?.source !== "word-change"),
      ),
    };
  });
}

export function copyWithApplied(
  stored: Y.XmlFragment,
  requests?: ReadonlySet<string>,
): Y.Doc | null {
  if (!requests?.size || !stored.doc) return null;
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(stored.doc));
  resolveProposals(
    copy.getXmlFragment(MIND_CONTENT_FIELD),
    (ref) => requests.has(ref.request),
    "accept",
  );
  return copy;
}
