import { ownPart } from "../../../shared/pictureText";
import type { PageText } from "../../documents/passages";

/** How a Document's own text starts, for whose it is: its first Unit's. */
export function documentStart(
  documents: {
    pageTexts(
      documentId: string,
      contentHash: string,
      from: number | null,
      to: number | null,
    ): readonly PageText[];
  },
  { id, contentHash }: { id: string; contentHash: string },
): string {
  const [first] = documents.pageTexts(id, contentHash, 1, 1);
  const unit = first ?? documents.pageTexts(id, contentHash, null, null)[0];
  return unit ? ownPart(unit).text : "";
}
