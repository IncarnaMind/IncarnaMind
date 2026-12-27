import { comparableSentence } from "../../../shared/sentences";
import type { CheckFigure, DataKind } from "../../api";
import type { EvidenceScope } from "../../documents/evidence";
import type { PreparedChatModel } from "../../providers/chat";
import type { RecordCitePlace } from "../../recordCites/referents";
import type { ClaimCheckRequest } from "./claimCheck";

/** A cited sentence to check: where it is, and the Documents it may be checked against. */
export interface Claim {
  blockId: string;
  occurrence: number;
  place: RecordCitePlace;
  text: string;
  noteText: string;
  context: string;
  scope: EvidenceScope;
  said?: string;
  figures?: CheckFigure[];
  framing?: string;
  units?: string;
}

export const requestOf = (
  claim: Claim,
  mindId: string,
  model: PreparedChatModel,
  signal: AbortSignal,
  sends?: readonly DataKind[],
): ClaimCheckRequest => ({
  claim: claim.said ?? comparableSentence(claim.text),
  ...(claim.figures && { figures: claim.figures }),
  recordClaim: claim.noteText,
  context: claim.context,
  scope: claim.scope,
  model,
  ...(sends && { sends }),
  mindId,
  place: claim.place,
  cacheKey: mindId,
  signal,
});
