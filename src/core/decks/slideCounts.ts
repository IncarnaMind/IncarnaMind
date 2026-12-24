import { openPackage } from "../documents/formats/zip";
import { Deck } from "../exports/pptxPatch/deck";
import { sameStored } from "../exports/pptxPatch/sameStored";

/** How many slides differ from the deck the sitting read, and how many are kept exactly. */
export async function slideCounts(base: Uint8Array, now: Uint8Array) {
  const before = openPackage(base);
  const after = openPackage(now);
  const parts = (await Deck.open(now).slides()).map((slide) => slide.part);
  const changed = parts.filter((part) => !sameStored(before, after, part)).length;
  return { changed, kept: parts.length - changed };
}
