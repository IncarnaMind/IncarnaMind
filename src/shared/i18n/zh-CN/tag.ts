import type { messages as english } from "../en/tag";

export const messages = {
  "tag.changeColor": "更改颜色",
  "tag.color": "颜色",
  "tag.delete": "删除",
  "tag.editDescription": "编辑描述…",
  "tag.merge": "合并到…",
  "tag.rename": "重命名",
  "tag.renameLabel": "“{name}”的新名称",
} satisfies Record<keyof typeof english, string>;
