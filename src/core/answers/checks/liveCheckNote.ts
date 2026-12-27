import * as Y from "yjs";
import { perNote } from "../../../shared/memo";
import { CALCULATED_FIGURE_NODE, CHART_NODE, DOCUMENT_CHIP_NODE } from "../../api";
import type { MindContent } from "../../mindContent";
import { wallCheckText } from "./builtInWallText";
import type { ClaimCheckDependencies, ClaimCheckRequest } from "./claimCheck";
import { type OutsideWallGate, outsideWallOmit, walledDetailOfLine } from "./outsideWall";
import { everySentence, recordPlaceOf } from "./sentences";
import { textEndsWithOmit } from "./textEnds";

export const mayHoldWithheld = perNote((blocks) => {
  const visit = (node: Y.XmlElement): boolean => {
    if ([CALCULATED_FIGURE_NODE, CHART_NODE, DOCUMENT_CHIP_NODE, "table"].includes(node.nodeName))
      return true;
    return node.toArray().some((child) => child instanceof Y.XmlElement && visit(child));
  };
  return blocks.toArray().some((node) => node instanceof Y.XmlElement && visit(node));
});

export type LiveNoteCheck =
  | { request: ClaimCheckRequest; detail?: never }
  | { request?: never; detail: string };

export function liveNoteCheck(
  content: Pick<MindContent, "read">,
  gateFor: (mindId: string) => OutsideWallGate | null,
  titleOf: (mindId: string) => string,
  request: ClaimCheckRequest,
  hasWallOutside?: (mindId: string) => boolean,
): LiveNoteCheck {
  const { mindId, place } = request;
  if (!mindId || !place || (hasWallOutside && !hasWallOutside(mindId))) return { request };
  return content.read(mindId, (blocks) => {
    if (!mayHoldWithheld(blocks)) return { request };
    const gate = gateFor(mindId);
    if (!gate) return { request };
    const omit = outsideWallOmit(blocks, gate);
    if (!omit) return { request };
    const sentence = everySentence(blocks, { noteHeadings: true }).find((each) => {
      const found = recordPlaceOf(each);
      return found.blockId === place.blockId && found.from === place.from;
    });
    if (!sentence) return { detail: "" };
    const detail = walledDetailOfLine(sentence, gate);
    if (detail !== null) return { detail };
    const given = wallCheckText(sentence, titleOf(mindId), omit);
    const { textEnds: _ends, clauses: _clauses, about: _about, ...rest } = request;
    const textEnds = request.textEnds ? textEndsWithOmit(blocks, omit.elements) : null;
    return {
      request: {
        ...rest,
        context: given.context,
        near: given.near,
        figures: given.figures,
        ...(textEnds && { textEnds }),
      },
    };
  });
}

export function noteRequestChanged(before: ClaimCheckRequest, after: LiveNoteCheck): boolean {
  if (after.detail !== undefined) return true;
  return (
    JSON.stringify([
      before.context,
      before.near,
      before.figures,
      before.textEnds,
      before.clauses,
      before.about,
    ]) !==
    JSON.stringify([
      after.request.context,
      after.request.near,
      after.request.figures,
      after.request.textEnds,
      after.request.clauses,
      after.request.about,
    ])
  );
}

export function withLiveCheckNotes<T extends ClaimCheckDependencies>(
  options: T,
  content: Pick<MindContent, "read">,
  gateFor: (mindId: string) => OutsideWallGate | null,
  titleOf: (mindId: string) => string,
  scopeMindOf: (targetId: string) => string,
) {
  const hasWallOutside = options.hasWallOutside;
  const mayRecheckIn = options.mayRecheckIn;
  const blockedDocuments = options.blockedDocuments;
  return {
    ...options,
    ...(hasWallOutside && { hasWallOutside: (id: string) => hasWallOutside(scopeMindOf(id)) }),
    ...(mayRecheckIn && {
      mayRecheckIn: (id: string, documentId: string) => mayRecheckIn(scopeMindOf(id), documentId),
    }),
    ...(blockedDocuments && {
      blockedDocuments: (id: string) => blockedDocuments(scopeMindOf(id)),
    }),
    refreshNote: (request: ClaimCheckRequest) =>
      liveNoteCheck(
        content,
        gateFor,
        titleOf,
        request,
        hasWallOutside && ((id) => hasWallOutside(scopeMindOf(id))),
      ),
  };
}
