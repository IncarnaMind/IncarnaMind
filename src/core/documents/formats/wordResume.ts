import { readWordDocument, type WordDocument } from "./docxImport";
import { openWordPackage, reviewOf } from "./docxPackage";
import type { KeptWhole } from "./wordControls";

const EVERYTHING: KeptWhole = { has: () => true };

/**
 * A Word file read to go on with its import, which had planned `total` Blocks. One begun before
 * controls opened counted each as one Block, so it is read with them closed (#4978).
 */
export async function readToResume(
  bytes: Uint8Array,
  closed: KeptWhole,
  total: number,
): Promise<WordDocument> {
  const pkg = await openWordPackage(bytes);
  const review = await reviewOf(pkg);
  const document = await readWordDocument(pkg, review, closed);
  return document.structure.blocks.length === total
    ? document
    : readWordDocument(pkg, review, EVERYTHING);
}
