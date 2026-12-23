import type * as Y from "yjs";
import { verificationOf } from "./verification";
import { wordOriginOf } from "./wordFiles";

export interface WordFileState {
  /** Made from someone else's file, which goes back to them. */
  othersFile: boolean;
  /** For a Note made by Verify: whether its Word file gets check comments (#110). */
  checkComments?: boolean;
}

/** What the Export menu needs to know of the Word file a Note came from. */
export function wordFileState(doc: Y.Doc): WordFileState {
  const verification = verificationOf(doc);
  return {
    othersFile: verification !== null || wordOriginOf(doc) === "someone-else",
    ...(verification && { checkComments: verification.comments }),
  };
}
