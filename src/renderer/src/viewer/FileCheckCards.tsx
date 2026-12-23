import type { Editor } from "@tiptap/core";
import type { CSSProperties, ReactNode } from "react";
import type * as Y from "yjs";
import { ClaimMark } from "../editor/ClaimCheckCard";
import { markOf, type ShownClaim } from "../editor/claimChecks";
import { type FileCard, FileCardContext } from "../editor/fileCardContext";
import { InReplyContext, MindIdContext } from "../editor/mindContext";

/** How far left of its line a mark stands, and how far apart two on one line stand. */
export const MARK_ROOM = 22;

export interface PlacedMark {
  claim: ShownClaim;
  shown: boolean;
  top: number;
  left: number;
}

/** What a file's marks and cards read from the check they belong to. */
export function FileCheckCards({
  card,
  targetId,
  children,
}: {
  card: FileCard;
  targetId: string;
  children: ReactNode;
}) {
  return (
    <FileCardContext.Provider value={card}>
      <InReplyContext.Provider value={true}>
        <MindIdContext.Provider value={targetId}>{children}</MindIdContext.Provider>
      </InReplyContext.Provider>
    </FileCardContext.Provider>
  );
}

/** A sentence's mark and card, as a Note's, read only. */
export function FileClaimMark(props: {
  claim: ShownClaim;
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
  inline?: boolean;
  shown: boolean;
  style: CSSProperties;
}) {
  return <ClaimMark {...props} reveal={false} onRevealed={() => undefined} />;
}

export function PlacedMarks({
  marks,
  ...of
}: {
  marks: readonly PlacedMark[];
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
}) {
  return marks.map(({ claim, shown, top, left }) => (
    <FileClaimMark
      key={`${claim.check.id}:${markOf(claim)}`}
      {...of}
      claim={claim}
      inline
      shown={shown}
      style={{ top, left }}
    />
  ));
}
