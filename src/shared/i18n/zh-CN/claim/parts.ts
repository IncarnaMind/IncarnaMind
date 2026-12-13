import type { messages as english } from "../../en/claim/parts";

export const messages = {
  "claim.parts.coverage": "覆盖 {total} 项中的 {covered} 项",
  "claim.parts.folded": "另外 {count} 处有依据",
  "claim.parts.folded.one": "另外 1 处有依据",
  "claim.parts.foldedBeforeEdit": "修改前另外 {count} 处有依据",
  "claim.parts.foldedBeforeEdit.one": "修改前另外 1 处有依据",
  "claim.parts.foldedLastChecked": "上次核对时另外 {count} 处有依据",
  "claim.parts.foldedLastChecked.one": "上次核对时另外 1 处有依据",
  "claim.parts.hide": "收起",
  "claim.parts.more": "另外 {count} 处",
} satisfies Record<keyof typeof english, string>;
