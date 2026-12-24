/** The words read from the pictures in a PDF's page, a slide or a Word section (#5038). */
import { cutUnit, type UnitText } from "./units";

type Pictured = Pick<UnitText, "text" | "label" | "anchors">;
type Ranged = { text: string; pageFrom: number | null; pageTo: number | null };

/** Whether the pictures in a Unit of a file were read. */
export const hasPictureText = ({ label }: Pick<UnitText, "label">): boolean =>
  label?.picturesFrom !== undefined;

/** A Unit as the file itself has it: without the words read from its pictures. */
export function ownPart<Unit extends Pictured>(unit: Unit): Unit {
  const from = unit.label?.picturesFrom;
  if (from === undefined || !unit.label) return unit;
  const { figures: _figures, picturesFrom: _from, ...label } = unit.label;
  const anchors = unit.anchors?.filter((anchor) => anchor.start < from);
  return {
    ...unit,
    text: unit.text.slice(0, from),
    label: Object.keys(label).length > 0 ? label : null,
    ...(unit.anchors !== undefined && { anchors: anchors && anchors.length > 0 ? anchors : null }),
  };
}

/** The words read from a Unit's pictures; "" for none. */
export const pictureTextOf = ({ text, label }: Pick<UnitText, "text" | "label">): string =>
  label?.picturesFrom === undefined ? "" : text.slice(label.picturesFrom).trimStart();

/** The words read from a Unit's pictures as a Unit of their own, from offset `from` of it on. */
export function picturePart<Unit extends Pictured>(
  unit: Unit,
): { unit: Unit; from: number } | null {
  const words = pictureTextOf(unit);
  if (words === "") return null;
  const from = unit.text.length - words.length;
  return { unit: cutUnit(unit, from, unit.text.length), from };
}

/** Whether a Passage is of its Unit's pictures, not of the text its file has. */
export const isOfPictures = (
  passage: Ranged,
  unit: (Pictured & Pick<UnitText, "page">) | undefined,
): boolean =>
  unit !== undefined &&
  hasPictureText(unit) &&
  passage.pageFrom === unit.page &&
  passage.pageTo === unit.page &&
  pictureTextOf(unit).includes(passage.text) &&
  !ownPart(unit).text.includes(passage.text);

/** The part of its Units a Passage was built from: their own text, or a Unit's pictures' words. */
export function partsOfPassage<Unit extends UnitText>(
  passage: Ranged,
  units: readonly Unit[],
): readonly Unit[] {
  if (!units.some(hasPictureText)) return units;
  const pictures = units[0] && isOfPictures(passage, units[0]) ? picturePart(units[0]) : null;
  return pictures ? [pictures.unit] : units.map(ownPart);
}
