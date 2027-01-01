import * as Y from "yjs";
import { CONTRADICTION_WATCH_KEY } from "../../../shared/contradictionWatch";
import { isCheckKey } from "../../../shared/markKeys";
import { MIND_CHECK_KEY, WORKBOOK_ROWS_KEY } from "../../../shared/mindCheck";
import { OPINIONS_KEY } from "../../../shared/opinions";
import { REFERENCE_ANSWERS_KEY } from "../../../shared/referenceEntries";
import { VERIFICATION_KEY } from "../../../shared/verification";
import {
  CLAIM_CHECK_MARK,
  MIND_CHECK_READ_FIELD,
  MIND_CHECK_UNREAD_FIELD,
  MIND_CONTENT_FIELD,
  MIND_SIGN_OFFS_FIELD,
} from "../../api";
import { MADE_FROM_KEY } from "../../fileNotes";
import { UNTOUCHED_KEY } from "./untouchedCheck";

const RECORDS = [MIND_CHECK_READ_FIELD, MIND_CHECK_UNREAD_FIELD, MIND_SIGN_OFFS_FIELD] as const;

/** The Note's settings that say what a check found, or what the User marked in it, not how the Note is. */
export const RESULT_SETTINGS: ReadonlySet<string> = new Set([
  CONTRADICTION_WATCH_KEY,
  MADE_FROM_KEY,
  MIND_CHECK_KEY,
  OPINIONS_KEY,
  REFERENCE_ANSWERS_KEY,
  UNTOUCHED_KEY,
  VERIFICATION_KEY,
  WORKBOOK_ROWS_KEY,
]);

const checkFormats = (text: Y.XmlText): Record<string, null> =>
  Object.fromEntries(
    (text.toDelta() as { attributes?: Record<string, unknown> }[]).flatMap(({ attributes }) =>
      Object.keys(attributes ?? {})
        .filter(isCheckKey)
        .map((key) => [key, null]),
    ),
  );

/** A Note's text as `state` holds it, without what its checks found and what the User marked in them. */
export function withoutResults(state: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    doc.transact(() => {
      const nodes = [...doc.getXmlFragment(MIND_CONTENT_FIELD).createTreeWalker(() => true)];
      for (const node of nodes) {
        if (node instanceof Y.XmlText) {
          const formats = checkFormats(node);
          if (Object.keys(formats).length > 0) node.format(0, node.length, formats);
        } else if (node instanceof Y.XmlElement && node.getAttribute(CLAIM_CHECK_MARK)) {
          node.removeAttribute(CLAIM_CHECK_MARK);
        }
      }
      for (const field of RECORDS) doc.getMap(field).clear();
    });
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}
