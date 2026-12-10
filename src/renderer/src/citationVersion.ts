import { useEffect, useRef, useState } from "react";
import type { CitationAttributes, RecheckResult } from "../../core/api";
import { quoteNotAtItsPlace } from "../../shared/citations";
import { core } from "./core";

type Rechecked =
  | (Pick<CitationAttributes, "documentId" | "contentHash" | "pageFrom" | "pageTo" | "quote"> &
      Partial<Pick<CitationAttributes, "location">>)
  | null;

const recheckInflight = new Map<string, Promise<RecheckResult>>();

function recheckKey(
  documentId: string,
  version: string | null,
  currentVersion: string | null | undefined,
  quote: string,
  pageFrom: number | null,
  pageTo: number | null,
  location: CitationAttributes["location"] | undefined,
  mindId: string | null,
  conversationId: string | null,
  lookElsewhere: boolean,
): string {
  return JSON.stringify([
    documentId,
    version,
    currentVersion ?? null,
    quote,
    pageFrom,
    pageTo,
    location ?? null,
    mindId,
    conversationId,
    lookElsewhere,
  ]);
}

/**
 * The core asked again about `citation` while `asked` is set, with what it gives once it answers:
 * null until then, and "failed" when it couldn't. In-flight calls are deduplicated across
 * simultaneous mounts, and `keepWhenUnasked` retains a settled result on the mounted Citation when
 * its card closes without keeping a cross-unmount cache that could go stale across wall/OCR changes.
 */
function useAsked(
  asked: boolean,
  citation: Rechecked,
  currentVersion: string | null | undefined,
  mindId: string | null,
  conversationId: string | null,
  lookElsewhere: boolean,
  failure: string,
  keepWhenUnasked = false,
): RecheckResult | "failed" | null {
  const documentId = citation?.documentId ?? null;
  const quote = citation?.quote ?? "";
  const pageFrom = citation?.pageFrom ?? null;
  const pageTo = citation?.pageTo ?? null;
  const version = citation?.contentHash ?? null;
  const location = citation?.location;
  const key =
    documentId !== null && quote !== ""
      ? recheckKey(
          documentId,
          version,
          currentVersion,
          quote,
          pageFrom,
          pageTo,
          location,
          mindId,
          conversationId,
          lookElsewhere,
        )
      : null;
  const [answer, setAnswer] = useState<{
    key: string | null;
    value: RecheckResult | "failed" | null;
  }>({ key, value: null });
  const settledRef = useRef<{ key: string; value: RecheckResult } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: checked again when the Document changes again.
  useEffect(() => {
    if (key === null) {
      settledRef.current = null;
      setAnswer({ key: null, value: null });
      return;
    }
    if (settledRef.current && settledRef.current.key !== key) {
      settledRef.current = null;
    }
    if (!asked || documentId === null || quote === "") {
      if (keepWhenUnasked && settledRef.current?.key === key) {
        setAnswer({ key, value: settledRef.current.value });
      } else {
        setAnswer({ key, value: null });
      }
      return;
    }
    if (keepWhenUnasked && settledRef.current?.key === key) {
      setAnswer({ key, value: settledRef.current.value });
      return;
    }
    setAnswer({ key, value: null });
    let current = true;
    let pending = recheckInflight.get(key);
    if (!pending) {
      pending = core
        .recheckCitation({
          documentId,
          quote,
          pageFrom,
          pageTo,
          contentHash: version,
          mindId,
          conversationId,
          location,
          ...(lookElsewhere && { lookElsewhere }),
        })
        .finally(() => {
          recheckInflight.delete(key);
        });
      recheckInflight.set(key, pending);
    }
    pending.then(
      (result) => {
        if (!current) return;
        if (
          keepWhenUnasked &&
          !("check" in result && result.check === "cant-check" && result.checkReason === "no-text")
        ) {
          settledRef.current = { key, value: result };
        }
        setAnswer({ key, value: result });
      },
      (error: unknown) => {
        console.error(failure, error);
        if (current) setAnswer({ key, value: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [
    asked,
    keepWhenUnasked,
    key,
    documentId,
    quote,
    pageFrom,
    pageTo,
    version,
    currentVersion,
    mindId,
    conversationId,
    location,
  ]);
  return answer.key === key ? answer.value : null;
}

/**
 * The Citation's quote looked for in its Document's current version, when the
 * Document changed after it was cited, with its words as they changed there;
 * null until the check returns, "failed" when it couldn't run, and null when
 * there is nothing to check.
 */
export function useCitationRecheck(
  citation: Rechecked,
  changed: boolean,
  currentVersion: string | null | undefined,
  /** The Note the Citation is in; null for one in no Note (`RecheckCitationInput.mindId`). */
  mindId: string | null,
  /** The conversation an Answer shows it in, when it does: its wall is asked too (#2782). */
  conversationId: string | null = null,
): RecheckResult | "failed" | null {
  return useAsked(
    changed,
    citation,
    currentVersion,
    mindId,
    conversationId,
    false,
    "A Citation's quote couldn't be checked against its Document's new version.",
  );
}

/**
 * The re-check a shown line about the quote is worded from (an open card, the viewer, or a
 * mounted Citation in an open Note): `recheck` itself, or, where it found the quote isn't at its
 * cited place, the core asked again with where the quote stands now (#3041), which reads the whole
 * version: null while that is looked for, and "failed" when it couldn't be, so the line says only
 * that the Document changed.
 */
export function useQuoteLook(
  citation: Rechecked,
  recheck: RecheckResult | "failed" | null,
  mindId: string | null,
  conversationId: string | null = null,
  fetch = true,
): RecheckResult | "failed" | null {
  const away = quoteNotAtItsPlace(recheck);
  const looked = useAsked(
    away && fetch,
    citation,
    away ? recheck.contentHash : null,
    mindId,
    conversationId,
    true,
    "Where a Citation's quote stands in its Document's new version couldn't be looked for.",
    away,
  );
  return away ? looked : recheck;
}
