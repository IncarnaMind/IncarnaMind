import { partsOfPassage } from "../../shared/pictureText";
import { toldOfPicture } from "../answers/readFromPicture";
import { sheetRowsGivenOut } from "../answers/wideRows";
import type { PageText } from "../documents/passages";
import type { WindowedPassage } from "../documents/search";
import type { PassageReading } from "./passageWindowFormat";

/** How a Passage's text is marked as an agent reads it (`PassageReading.marked`). */
export function markedPassage(
  passage: WindowedPassage,
  unitsFrom: (pageFrom: number, pageTo: number) => PageText[],
): PassageReading["marked"] {
  const { pageFrom, pageTo, documentKind, text } = passage;
  if (pageFrom === null || pageTo === null) return undefined;
  if (documentKind !== "xlsx" && documentKind !== "csv") {
    return (shown) => toldOfPicture(shown, partsOfPassage(passage, unitsFrom(pageFrom, pageTo)));
  }
  // A sheet's rows set aside or out of view are marked, and its wide rows labelled, as an agent reads them (#3963).
  return (shown, start, focus) =>
    sheetRowsGivenOut(shown, text, unitsFrom(pageFrom, pageTo), start, focus);
}
