/**
 * What was corrected in a deck on the way to each version the app wrote (#5062), so the line on
 * the figures it still says off its slides holds through a second correction, a new sitting, an
 * AI's change of something else and an Undo. By the version's content hash: a version another
 * program wrote has none.
 */
import type { LeftFigures } from "../api";
import { hashBytes } from "../documents/files";
import { leftInDeck, type SlideChange, slideChanges } from "../exports/pptxPatch/leftFigures";

export type DeckCorrections = ReturnType<typeof createDeckCorrections>;

export function createDeckCorrections() {
  const byVersion = new Map<string, readonly SlideChange[]>();

  /** Null too where it couldn't be told: the deck is written, whatever is said about it. */
  const orNull = async (look: () => Promise<LeftFigures | null>): Promise<LeftFigures | null> => {
    try {
      return await look();
    } catch (error) {
      console.error("The figures left in a corrected deck couldn't be looked for.", error);
      return null;
    }
  };

  return {
    /**
     * `to` was written over `from`: the corrected figures it still says. `since`: the deck its
     * sitting began on, as a figure can be taken out in one gesture and written in another.
     */
    wrote(from: Uint8Array, to: Uint8Array, since = from): Promise<LeftFigures | null> {
      return orNull(async () => {
        const changes = [
          ...(byVersion.get(hashBytes(from)) ?? []),
          ...(await slideChanges(from, to)),
          ...(since === from ? [] : await slideChanges(since, to)),
        ];
        const once = [...new Map(changes.map((each) => [JSON.stringify(each), each])).values()];
        byVersion.set(hashBytes(to), once);
        return leftInDeck(once, to);
      });
    },

    /** The deck was put back to the version `hash` named, as `bytes`: what that one still says. */
    wentBack(hash: string, bytes: Uint8Array): Promise<LeftFigures | null> {
      return orNull(async () => {
        const changes = byVersion.get(hash) ?? [];
        byVersion.set(hashBytes(bytes), changes);
        return leftInDeck(changes, bytes);
      });
    },
  };
}
