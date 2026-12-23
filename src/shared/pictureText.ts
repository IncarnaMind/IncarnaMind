/** The words read from the pictures in a PDF's page, a slide or a Word section (#5038). */
import type { UnitText } from "./units";

type Pictured = Pick<UnitText, "text" | "label" | "anchors">;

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
