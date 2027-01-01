import type * as Y from "yjs";
import { judgedOtherwise } from "../../../shared/claimChecks";
import { isWorkSettled } from "../../../shared/workedFigures";
import type { JudgedWith } from "../../api";
import { judgedEach } from "./standing";

/**
 * The results in `blocks` that read otherwise now than what they were judged with, with what each
 * would be judged with now (`judgedNow`), by id: what a reading needs of `judgedNow` to say which
 * need a new check or add up again, kept for Home's rows when the Note is stored (#3986).
 */
export function reframedNow(blocks: Y.XmlFragment, title: string): Map<string, JudgedWith> {
  const reframed = new Map<string, JudgedWith>();
  for (const { id, recorded, now } of judgedEach(blocks, title)) {
    if (judgedOtherwise(recorded, now) || isWorkSettled(recorded, now)) reframed.set(id, now);
  }
  return reframed;
}
