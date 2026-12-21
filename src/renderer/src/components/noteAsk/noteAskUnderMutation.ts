const OWN_ATTRS = new Set([
  "data-rows",
  "data-fit",
  "data-fit-trim",
  "data-fit-r1",
  "data-fit-r1-trim",
  "data-fit-r2",
  "style",
]);

export const OBSERVED_ATTRS = [
  "data-mode",
  "data-scope-kind",
  "data-scope-fixed",
  "data-walled",
  "data-agent-id",
];

export function isOwnAttrMutation(row: HTMLElement, records: readonly MutationRecord[]): boolean {
  return records.every(
    (r) =>
      r.type === "attributes" &&
      r.target === row &&
      r.attributeName !== null &&
      OWN_ATTRS.has(r.attributeName),
  );
}

/** Captures label text and DOM attributes `computeNoteAskUnderFit` reads so no-op mutations skip layout. */
export function rowMutationKey(row: HTMLElement): string {
  const parts = [row.textContent ?? ""];
  for (const el of row.querySelectorAll("*")) {
    parts.push(
      el.tagName,
      el.getAttribute("data-testid") ?? "",
      el.getAttribute("class") ?? "",
      el.getAttribute("style") ?? "",
      el.hasAttribute("hidden") ? "1" : "0",
      el.getAttribute("data-mode") ?? "",
      el.getAttribute("data-scope-kind") ?? "",
      el.hasAttribute("data-scope-fixed") ? "1" : "0",
      el.hasAttribute("data-walled") ? "1" : "0",
      el.getAttribute("data-agent-id") ?? "",
    );
  }
  return parts.join("\0");
}
