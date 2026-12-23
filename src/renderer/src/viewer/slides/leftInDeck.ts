/**
 * The corrected figures a deck still says where the User can't change them on a slide (#5062),
 * kept with the version they were read in: the line over the deck goes once another program, or
 * Put back, makes the deck another version.
 */
import { create } from "zustand";
import type { Document, LeftFigures } from "../../../../core/api";
import { useHandVersions, wroteByHand } from "./handVersions";

interface Left {
  version: string;
  figures: LeftFigures;
}

const useLeft = create<{ byDocument: Readonly<Record<string, Left>> }>(() => ({ byDocument: {} }));

/** Takes what a correction of the deck, or its Undo, left behind in `version`. */
export function tookCorrection(written: {
  documentId: string;
  contentHash: string;
  leftFigures?: LeftFigures;
}): void {
  useLeft.setState(({ byDocument }) => {
    const { [written.documentId]: _, ...others } = byDocument;
    return {
      byDocument: written.leftFigures
        ? {
            ...others,
            [written.documentId]: { version: written.contentHash, figures: written.leftFigures },
          }
        : others,
    };
  });
}

export function useLeftInDeck({
  id,
  contentHash,
}: Pick<Document, "id" | "contentHash">): LeftFigures | null {
  const left = useLeft((state) => state.byDocument[id]);
  const shown = useHandVersions(
    (state) =>
      left !== undefined &&
      (left.version === contentHash || wroteByHand(state, id, left.version, contentHash)),
  );
  return left && shown ? left.figures : null;
}
