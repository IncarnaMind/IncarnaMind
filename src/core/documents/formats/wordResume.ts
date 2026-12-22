import { readWordDocument, type WordDocument } from "./docxImport";
import { openWordPackage, reviewOf } from "./docxPackage";
import type { ClosedControls } from "./wordControls";

const EVERY_CONTROL: ClosedControls = { has: () => true };

/**
 * A Word file read to go on with its import, which had planned `total` Blocks. One begun before
 * controls opened counted each as one Block, so it is read with them closed (#4978).
 */
export async function readToResume(
  bytes: Uint8Array,
  closed: ClosedControls,
  total: number,
): Promise<WordDocument> {
  const pkg = await openWordPackage(bytes);
  const review = await reviewOf(pkg);
  const document = await readWordDocument(pkg, review, closed);
  return document.structure.blocks.length === total
    ? document
    : readWordDocument(pkg, review, EVERY_CONTROL);
}
