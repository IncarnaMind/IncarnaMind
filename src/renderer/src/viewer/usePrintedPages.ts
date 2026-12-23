import { useEffect, useState } from "react";
import type { CheckDoc } from "../../../core/api";
import { printedPagesOf } from "../../../shared/printedPages";
import { core } from "../core";

const NONE: ReadonlyMap<number, string> = new Map();

/** The names the version of a PDF that was checked prints for its pages, as a Citation gives them; null while they are read. */
export function usePrintedPages(of: CheckDoc["of"] | null): ReadonlyMap<number, string> | null {
  const [names, setNames] = useState<ReadonlyMap<number, string> | null>(null);
  const [documentId, contentHash] =
    of?.kind === "file" ? [of.documentId, of.contentHash] : [null, null];
  useEffect(() => {
    if (documentId === null || contentHash === null) return;
    let current = true;
    core
      .readVersionText({ documentId, contentHash, pageFrom: null, pageTo: null })
      .then((text) => current && setNames(printedPagesOf(text?.pages ?? [])))
      .catch((error: unknown) => {
        console.error("The names of the file's pages weren't read.", error);
        if (current) setNames(NONE);
      });
    return () => {
      current = false;
    };
  }, [documentId, contentHash]);
  return names;
}
