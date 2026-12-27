import * as Y from "yjs";
import { isLeftOut } from "../../leftOut";
import { wordsOf } from "./sentences";

export const captionOf = (
  table: Y.XmlElement,
  isGiven = false,
  omit?: ReadonlySet<Y.XmlElement>,
): string => {
  const before = table.prevSibling;
  if (!(before instanceof Y.XmlElement) || before.nodeName === "table") return "";
  return (isGiven && isLeftOut(before)) || omit?.has(before) ? "" : wordsOf(before).trim();
};
