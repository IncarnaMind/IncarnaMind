import type { NodeJSON } from "../../../shared/blockJson";

/** A list item of a draft as the editor draws it, and what holds its Blocks: a checklist's beside its box. */
export function draftListItem(
  node: NodeJSON,
  doc: Document,
): { item: HTMLElement; holder: HTMLElement } {
  const item = doc.createElement("li");
  if (node.type !== "taskItem") return { item, holder: item };
  const ticked = node.attrs?.checked === true;
  item.setAttribute("data-checked", String(ticked));
  const box = doc.createElement("input");
  box.type = "checkbox";
  box.checked = ticked;
  box.disabled = true;
  const label = doc.createElement("label");
  label.appendChild(box);
  const holder = doc.createElement("div");
  item.append(label, holder);
  return { item, holder };
}
