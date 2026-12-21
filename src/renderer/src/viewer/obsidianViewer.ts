import { useEffect, useMemo, useState } from "react";
import type { Document, ResolvedVaultLink, VaultLinkRequest } from "../../../core/api";
import type { SourceUnit } from "../../../core/documents/formats/text";
import type { ObsidianNote } from "../../../shared/obsidian";
import { core } from "../core";
import { useAppStore } from "../store";
import { headingIndexes } from "./textHeadings";

const foldHeading = (value: string): string =>
  value
    .normalize("NFC")
    .replace(/\[\[|\]\]|%%|[:|#^]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("en-US");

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

const membershipKeyCache = new WeakMap<readonly Document[], Map<string, string>>();

/**
 * Stable membership key for the Linked folder holding `documentId`, changing only when a file in
 * that folder is added, moved, removed, or becomes missing/available (ignoring status/progress).
 */
export function vaultMembershipKey(documents: readonly Document[], documentId: string): string {
  const current = documents.find((doc) => doc.id === documentId);
  const folderId = current?.linkedFolderId;
  if (!folderId) return "";
  let byFolder = membershipKeyCache.get(documents);
  const cached = byFolder?.get(folderId);
  if (cached !== undefined) return cached;
  const entries: string[] = [];
  for (const doc of documents) {
    if (doc.linkedFolderId !== folderId) continue;
    entries.push(`${doc.id}\0${doc.path}\0${doc.fileStatus === "missing" ? "m" : "a"}`);
  }
  entries.sort();
  const key = entries.join("\n");
  if (!byFolder) {
    byFolder = new Map();
    membershipKeyCache.set(documents, byFolder);
  }
  byFolder.set(folderId, key);
  return key;
}

/** Resolves wikilinks and embeds in an Obsidian vault note, refreshing when its vault's files change. */
export function useResolvedVaultLinks(
  documentId: string,
  obsidian: ObsidianNote | null,
): readonly ResolvedVaultLink[] {
  const vaultKey = useAppStore((state) =>
    obsidian ? vaultMembershipKey(state.documents, documentId) : "",
  );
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
    if (!obsidian || requests.length === 0 || vaultKey === "") {
      setResolved([]);
      return;
    }
    let cancelled = false;
    core.resolveVaultLinks(documentId, requests).then(
      (list) => {
        if (!cancelled) setResolved(list);
      },
      (error) => {
        console.error("viewer.obsidian.resolveVaultLinksFailed", error);
        if (!cancelled) setResolved([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [documentId, obsidian, requests, vaultKey]);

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
