import * as Y from "yjs";
import { ownTextLength, waitsForUser } from "../../shared/askedChanges";
import { MIND_CONTENT_FIELD } from "../api";
import type { NoteRequestPurpose } from "./noteAskPurpose";
import { type NamedChange, type NamedNote, type ProposeOptions, proposeNamed } from "./proposals";
import type { OwnProposals } from "./reviseProposal";
import { updateCitationWaits } from "./updateCitationGuard";

export const hasNamedUpdate = (purpose: NoteRequestPurpose | undefined): boolean =>
  purpose?.kind === "update-citation" && purpose.target?.replaces !== undefined;

interface ProposeHoldInput {
  mindId: string;
  blocks: Y.XmlFragment;
  mayHold: boolean;
  proposeBase: Omit<ProposeOptions, "made">;
  prepare(blocks: Y.XmlFragment): { note: NamedNote; placed: NamedChange[]; own?: OwnProposals };
  agent: string;
  pairingId: string;
  createdAt: string;
  instruction?: string;
}

/**
 * Checks on a copy of the Note whether `propose_changes` must wait for the User: either because it
 * would rewrite most of their own text (#3839) or because an Update the sentence passes only under
 * the words the program named past the app's own sentence (#4637).
 */
export function checkProposeHold({
  mindId,
  blocks,
  mayHold,
  proposeBase,
  prepare,
  agent,
  pairingId,
  createdAt,
  instruction,
}: ProposeHoldInput): { held: boolean; pastSentence: boolean } {
  const update = proposeBase.updateCitation;
  const named = typeof update === "object" && "kind" in update && hasNamedUpdate(update);
  const ownText = mayHold && ownTextLength(blocks, mindId) > 0;
  if (!blocks.doc || (!ownText && !named)) return { held: false, pastSentence: false };
  const { note, placed, own } = prepare(blocks);
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(blocks.doc));
    const copyBlocks = copy.getXmlFragment(MIND_CONTENT_FIELD);
    proposeNamed(copyBlocks, note, placed, {
      ...proposeBase,
      made: {
        source: "outside-agent",
        agent,
        pairingId,
        createdAt,
        ...(instruction !== undefined && { requested: "edit" as const, instruction }),
      },
      allowEmptyTab: true,
      ...(own !== undefined && { own }),
    });
    const pastSentence =
      update !== undefined &&
      named &&
      updateCitationWaits(
        copyBlocks,
        proposeBase.request,
        update,
        proposeBase.cannotCite,
        proposeBase.wallWriting,
      );
    return {
      pastSentence,
      held:
        mayHold &&
        (pastSentence || (ownText && waitsForUser(copy, new Set([proposeBase.request]), mindId))),
    };
  } finally {
    copy.destroy();
  }
}
