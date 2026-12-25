/** What a tab draws that can hold more, or stranger, content than can be drawn. */
export interface DrawnItem {
  kind: "document" | "mind" | "canvas";
  id: string;
}

const KINDS: readonly unknown[] = ["document", "mind", "canvas"] satisfies DrawnItem["kind"][];

export const isDrawnItem = (value: unknown): value is DrawnItem =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  KINDS.includes(value.kind) &&
  "id" in value &&
  typeof value.id === "string";

export const sameItem = (a: DrawnItem, b: DrawnItem): boolean => a.kind === b.kind && a.id === b.id;
