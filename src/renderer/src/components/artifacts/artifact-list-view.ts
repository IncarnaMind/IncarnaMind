// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { AiOutput, AiOutputKind } from "../../../../core/api";
import {
  artifactFilterKindLabel,
  artifactKindLabel,
  artifactMadeByLabel,
  artifactName,
  artifactProgramLabel,
  type TranslateFn,
} from "./artifact-display-labels";

export type ArtifactListFilter = {
  /** Empty means every kind. */
  kinds: readonly AiOutputKind[];
  /** Program names; empty means every program. */
  programs: readonly string[];
};

export const EMPTY_ARTIFACT_LIST_FILTER: ArtifactListFilter = {
  kinds: [],
  programs: [],
};

export type ArtifactListSortField = "name" | "kind" | "program" | "when";
export type ArtifactListSortDirection = "asc" | "desc";
export type ArtifactListSort = {
  field: ArtifactListSortField;
  direction: ArtifactListSortDirection;
};

export const DEFAULT_ARTIFACT_LIST_SORT: ArtifactListSort = {
  field: "when",
  direction: "desc",
};

const KIND_ORDER: readonly AiOutputKind[] = ["note", "canvas", "word", "file"];

export function canOpenArtifact(item: AiOutput): boolean {
  if (item.deleted) return false;
  if (item.kind === "note") return Boolean(item.note?.mindId);
  if (item.kind === "canvas") return Boolean(item.canvas?.canvasId);
  return Boolean(item.file?.documentId);
}

export function countArtifactListFilters(filter: ArtifactListFilter): number {
  return Number(filter.kinds.length > 0) + Number(filter.programs.length > 0);
}

/**
 * asc → desc → off, where off is the default order (When, newest first). On the When column
 * itself off would change nothing, so it flips between desc and asc instead.
 */
export function nextArtifactListSort(
  current: ArtifactListSort,
  field: ArtifactListSortField,
): ArtifactListSort {
  if (current.field !== field) {
    return { field, direction: field === "when" ? "desc" : "asc" };
  }
  if (current.direction === "asc") {
    return { field, direction: "desc" };
  }
  return field === DEFAULT_ARTIFACT_LIST_SORT.field
    ? { field, direction: "asc" }
    : DEFAULT_ARTIFACT_LIST_SORT;
}

export type ArtifactKindOption = { kind: AiOutputKind; label: string; count: number };
export type ArtifactProgramOption = { program: string; label: string; count: number };

/** Kinds present in the list, in canonical order, so the menu never offers an empty kind. */
export function artifactKindOptions(
  items: readonly AiOutput[],
  t: TranslateFn,
): ArtifactKindOption[] {
  const counts = new Map<AiOutputKind, number>();
  for (const item of items) {
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  }
  const result: ArtifactKindOption[] = [];
  for (const kind of KIND_ORDER) {
    const count = counts.get(kind) ?? 0;
    if (count > 0) {
      result.push({ kind, label: artifactFilterKindLabel(kind, t), count });
    }
  }
  return result;
}

/** Programs present in the list, in first-seen order, with counts. */
export function artifactProgramOptions(
  items: readonly AiOutput[],
  t: TranslateFn,
): ArtifactProgramOption[] {
  const options = new Map<string, ArtifactProgramOption>();
  for (const item of items) {
    const label = artifactProgramLabel(item, t);
    const existing = options.get(label);
    if (existing) {
      existing.count += 1;
    } else {
      options.set(label, { program: label, label, count: 1 });
    }
  }
  return Array.from(options.values());
}

export function filterArtifactList(
  items: readonly AiOutput[],
  filter: ArtifactListFilter,
  t: TranslateFn,
): readonly AiOutput[] {
  if (countArtifactListFilters(filter) === 0) return items;
  const kinds = filter.kinds.length > 0 ? new Set(filter.kinds) : null;
  const programs = filter.programs.length > 0 ? new Set(filter.programs) : null;
  return items.filter((item) => {
    if (kinds && !kinds.has(item.kind)) return false;
    if (programs && !programs.has(artifactProgramLabel(item, t))) return false;
    return true;
  });
}

function sortKey(item: AiOutput, field: ArtifactListSortField, t: TranslateFn): string | number {
  switch (field) {
    case "name":
      return artifactName(item, t);
    case "kind":
      return artifactKindLabel(item, t);
    case "program":
      return artifactMadeByLabel(item, t);
    case "when":
      return Date.parse(item.createdAt);
  }
}

export function sortArtifactList(
  items: readonly AiOutput[],
  sort: ArtifactListSort | null,
  locale: string | undefined,
  t: TranslateFn,
): readonly AiOutput[] {
  if (!sort || items.length < 2) return items;
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  const sign = sort.direction === "asc" ? 1 : -1;
  const decorated = items.map((item, index) => ({
    item,
    index,
    key: sortKey(item, sort.field, t),
  }));
  decorated.sort((left, right) => {
    const a = left.key;
    const b = right.key;
    if (typeof a === "number" && typeof b === "number") {
      const aMissing = Number.isNaN(a);
      const bMissing = Number.isNaN(b);
      if (aMissing || bMissing) {
        return aMissing === bMissing ? left.index - right.index : aMissing ? 1 : -1;
      }
      return (a - b) * sign || left.index - right.index;
    }
    return collator.compare(String(a), String(b)) * sign || left.index - right.index;
  });
  return decorated.map(({ item }) => item);
}
