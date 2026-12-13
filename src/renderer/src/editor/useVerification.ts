import { useEffect, useState } from "react";
import type * as Y from "yjs";
import {
  observeVerification,
  type Verification,
  verificationOf,
} from "../../../shared/verification";

/** What a Note made to check a file someone else wrote checks, as it changes (#97). */
export function useVerification(doc: Y.Doc): Verification | null {
  const [verification, setVerification] = useState(() => verificationOf(doc));
  useEffect(() => {
    setVerification(verificationOf(doc));
    return observeVerification(doc, () => setVerification(verificationOf(doc)));
  }, [doc]);
  return verification;
}
