import * as Y from "yjs";
import { readClaimCheck, type StoredClaimCheck, storedCheck } from "../../../shared/claimChecks";
import { countingCheckOf } from "../../../shared/markKeys";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
} from "../../api";
import { layout } from "../../proposals/write";
import type { MarkedSentence } from "./sentences";

interface Run {
  insert: string | Record<string, unknown>;
  attributes?: Record<string, unknown>;
}

const writeCheck = (
  element: Y.XmlElement<Record<string, string | StoredClaimCheck>>,
  check: ClaimCheckAttributes,
) => element.setAttribute(CLAIM_CHECK_MARK, storedCheck(check));

/**
 * Changes every matching check's result in one pass over the Note's marks (#4873). Returns how
 * many marks matched.
 */
export function updateMarkedChecks(
  marks: readonly MarkedSentence[],
  ids: ReadonlySet<string>,
  change: (check: ClaimCheckAttributes) => ClaimCheckAttributes,
): number {
  if (ids.size === 0) return 0;
  const byElement = new Map<Y.XmlElement, Map<string, ClaimCheckAttributes>>();
  let updated = 0;
  for (const marked of marks) {
    if (!ids.has(marked.check.id)) continue;
    const changed = change(marked.check);
    updated += 1;
    if (changed === marked.check) continue;
    if (marked.element.nodeName === CHART_NODE) {
      writeCheck(marked.element, changed);
      continue;
    }
    let edits = byElement.get(marked.element);
    if (!edits) {
      edits = new Map();
      byElement.set(marked.element, edits);
    }
    edits.set(marked.check.id, changed);
  }
  for (const [element, edits] of byElement) {
    for (const { node } of layout(element)) {
      if (node instanceof Y.XmlElement && node.nodeName === CALCULATED_FIGURE_NODE) {
        const check = readClaimCheck(node.getAttribute(CLAIM_CHECK_MARK));
        const changed = check ? edits.get(check.id) : undefined;
        if (changed) writeCheck(node, changed);
      }
      if (!(node instanceof Y.XmlText)) continue;
      let offset = 0;
      for (const run of node.toDelta() as Run[]) {
        const length = typeof run.insert === "string" ? run.insert.length : 1;
        // Only where this check counts: one that lost to another on these words lands nowhere.
        const counting = countingCheckOf(run.attributes);
        const id = counting ? readClaimCheck(counting.attrs)?.id : undefined;
        const changed = id !== undefined ? edits.get(id) : undefined;
        if (counting && changed)
          node.format(offset, length, { [counting.key]: storedCheck(changed) });
        offset += length;
      }
    }
  }
  return updated;
}
