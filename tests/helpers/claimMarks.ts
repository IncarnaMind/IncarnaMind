import * as Y from "yjs";
import type { ClaimCheckAttributes } from "../../src/core";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { countingCheckOf } from "../../src/shared/markKeys";
import type { MindClient } from "./mindClient";

export function* elementsOf(parent: Y.XmlFragment | Y.XmlElement): Generator<Y.XmlElement> {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    yield child;
    yield* elementsOf(child);
  }
}

/** Changes the checks a Note's sentences hold, as a control beside one does in the editor. */
export function rewriteChecks(
  client: MindClient,
  change: (check: ClaimCheckAttributes) => ClaimCheckAttributes,
) {
  client.doc.transact(() => {
    for (const element of elementsOf(client.blocks))
      for (const text of element.toArray()) {
        if (!(text instanceof Y.XmlText)) continue;
        let offset = 0;
        for (const run of text.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[]) {
          const length = typeof run.insert === "string" ? run.insert.length : 1;
          const key = countingCheckOf(run.attributes)?.key;
          const check = key ? readClaimCheck(run.attributes?.[key]) : null;
          if (key && check) text.format(offset, length, { [key]: change(check) });
          offset += length;
        }
      }
  });
}
