import { useEffect, useMemo, useState } from "react";
import type { ResolvedVaultLink, VaultLinkRequest } from "../../../core/api";
import type { SourceUnit } from "../../../core/documents/formats/text";
import { type ObsidianNote, parseObsidianNote } from "../../../shared/obsidian";
import { findQuote } from "../../../shared/quoteMatch";
import { core } from "../core";
import { useAppStore, type ViewerTarget } from "../store";
import type { QuoteRange } from "./quoteSteps";
import { headingIndexes } from "./textHeadings";

const foldHeading = (value: string): string =>
  value.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("en-US");

/**
 * Finds the heading index (`data-heading`) matching an Obsidian `#Heading` or `#Parent#Child`
 * subpath; returns null when the heading no longer exists (the viewer then opens at the top).
 */
export function findHeadingIndex(
  units: readonly SourceUnit[],
  heading: string | undefined,
): number | null {
  if (!heading) return null;
  const parts = heading.split("#").map(foldHeading).filter(Boolean);
  if (parts.length === 0) return null;
  const entries = [...headingIndexes(units)].filter(([, index]) => index >= 0);
  if (parts.length > 1) {
    for (const [unit, index] of entries) {
      const path = (unit.label?.path ?? []).map(foldHeading);
      if (
        path.length >= parts.length &&
        parts.every((part, at) => path[path.length - parts.length + at] === part)
      ) {
        return index;
      }
    }
  }
  const wanted = parts.at(-1) ?? "";
  for (const [unit, index] of entries) {
    const title = foldHeading(unit.label?.path?.at(-1) ?? "");
    if (title === wanted) return index;
  }
  return null;
}

/**
 * Fallback highlight matching for a pre-upgrade Citation on an Obsidian vault note whose stored
 * quote still contains brackets or whose unit number shifted when front matter left the body (#576).
 */
export function fallbackObsidianHighlight(
  body: string,
  units: readonly SourceUnit[],
  quotes: readonly string[],
  target: ViewerTarget,
): QuoteRange[] {
  const several = quotes.length > 1;
  const sectionHeading =
    target.citation?.location?.kind === "section" ? target.citation.location.heading : null;
  const matchingUnits = sectionHeading
    ? units.filter((unit) => {
        const heading = unit.label?.path?.at(-1);
        return heading !== undefined && foldHeading(heading) === foldHeading(sectionHeading);
      })
    : [];
  const ranges: QuoteRange[] = [];
  quotes.forEach((rawQuote, index) => {
    const cleaned = parseObsidianNote(rawQuote).body.trim();
    const candidates = cleaned && cleaned !== rawQuote ? [rawQuote, cleaned] : [rawQuote];
    for (const candidate of candidates) {
      if (matchingUnits.length > 0) {
        const first = matchingUnits[0];
        const last = matchingUnits.at(-1);
        if (first && last) {
          const inside = findQuote(body.slice(first.start, last.end), candidate);
          if (inside) {
            for (const r of inside) {
              ranges.push({
                start: r.start + first.start,
                end: r.end + first.start,
                ...(several && { quote: index }),
              });
            }
            return;
          }
        }
      }
      const anywhere = findQuote(body, candidate);
      if (anywhere) {
        for (const r of anywhere) {
          ranges.push({
            start: r.start,
            end: r.end,
            ...(several && { quote: index }),
          });
        }
        return;
      }
    }
  });
  return ranges.sort((a, b) => a.start - b.start);
}

/** Resolves wikilinks and embeds in an Obsidian vault note, refreshing when the Library changes. */
export function useResolvedVaultLinks(
  documentId: string,
  obsidian: ObsidianNote | null,
): readonly ResolvedVaultLink[] {
  const documents = useAppStore((state) => state.documents);
  const requests = useMemo((): VaultLinkRequest[] => {
    if (!obsidian) return [];
    return obsidian.spans.map((span) =>
      span.kind === "highlight"
        ? { target: "", embed: false }
        : {
            target: span.target ?? "",
            ...(span.subpath !== undefined && { subpath: span.subpath }),
            embed: span.kind === "embed",
          },
    );
  }, [obsidian]);

  const [resolved, setResolved] = useState<readonly ResolvedVaultLink[]>([]);
  useEffect(() => {
    if (!obsidian || requests.length === 0 || documents.length === 0) {
      setResolved([]);
      return;
    }
    let cancelled = false;
    core.resolveVaultLinks(documentId, requests).then(
      (list) => {
        if (!cancelled) setResolved(list);
      },
      () => {
        if (!cancelled) setResolved([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [documentId, obsidian, requests, documents]);

  return resolved;
}

export function useObsidianLinkContext(documentId: string, obsidian: ObsidianNote | null) {
  const resolved = useResolvedVaultLinks(documentId, obsidian);
  return useMemo(
    () =>
      obsidian
        ? { documentId, spans: obsidian.spans, resolved, onOpenDocument: openVaultTarget }
        : null,
    [documentId, obsidian, resolved],
  );
}

export function openVaultTarget(target: {
  documentId: string;
  heading?: string;
  page?: number;
}): void {
  void useAppStore.getState().openDocument(
    {
      documentId: target.documentId,
      ...(target.heading && { heading: target.heading }),
      ...(target.page !== undefined && { pageFrom: target.page, pageTo: target.page }),
    },
    { as: "list", focus: true },
  );
}
