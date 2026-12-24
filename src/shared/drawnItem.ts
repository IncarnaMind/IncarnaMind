/** What a tab draws that can hold more, or stranger, content than its window can draw. */
export interface DrawnItem {
  kind: "document" | "mind";
  id: string;
}

export const isDrawnItem = (value: unknown): value is DrawnItem =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  (value.kind === "document" || value.kind === "mind") &&
  "id" in value &&
  typeof value.id === "string";

export const sameItem = (a: DrawnItem, b: DrawnItem): boolean => a.kind === b.kind && a.id === b.id;
