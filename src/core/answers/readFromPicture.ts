import { hasPictureText } from "../../shared/pictureText";
import type { UnitText } from "../../shared/units";

/** Told to an AI beside words read from a picture in a file: a chart's come loose (#5038). */
export const READ_FROM_PICTURE =
  "[Read from a picture: a number counts only with words on its own line.]";

/** A Passage's text as an AI reads it: `parts` is what it was built from (`partsOfPassage`). */
export const toldOfPicture = (text: string, parts: readonly UnitText[]): string =>
  parts.some(hasPictureText) ? `${READ_FROM_PICTURE}\n${text}` : text;
