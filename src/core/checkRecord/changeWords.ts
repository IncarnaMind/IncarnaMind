import { INLINE_NODE } from "../../shared/sentences";
import type { ClaimChange } from "../api";
import type { Translator } from "./labels";

/** On one line, without the places a footnote's number or a picture holds in it. */
export const oneLine = (text: string): string =>
  text.replaceAll(INLINE_NODE, "").replace(/\s+/gu, " ").trim();

/** The whole sentence as it should read; the change alone where its words don't stand in it once. */
export function changeText(sentence: string, change: ClaimChange, t: Translator): string {
  const at = sentence.indexOf(change.replace);
  if (at >= 0 && at === sentence.lastIndexOf(change.replace)) {
    const corrected = oneLine(
      sentence.slice(0, at) + change.with + sentence.slice(at + change.replace.length),
    );
    if (corrected !== "") return t("corrections.write", { sentence: corrected });
  }
  const old = oneLine(change.replace);
  return change.with.trim() === ""
    ? t("corrections.takeOut", { old })
    : t("corrections.replace", { old, new: oneLine(change.with) });
}
