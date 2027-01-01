import type { messages as english } from "../../en/claim/change";

export const messages = {
  "claim.change.dropDown": "这个回答是下拉选项，请在 Word 里选择。",
  "claim.change.offList": "这个单元格只能填列表里的选项。",
  "claim.change.inside": "这会删掉引用或算出的数字。请让你的 AI 修改这句。",
  "claim.change.title": "建议改为",
  "claim.change.underReview": "这些文字上有一处待你处理的修改，请先接受或拒绝它。",
} satisfies Record<keyof typeof english, string>;
