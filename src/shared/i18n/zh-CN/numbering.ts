import type { messages as english } from "../en/numbering";

export const messages = {
  "numbering.chinese": "中文公文",
  "numbering.clauses": "条款",
  "numbering.command": "编号…",
  "numbering.continue": "继续编号",
  "numbering.default": "默认",
  "numbering.keywords": "编号 列表 编号列表 多级编号 条款 中文公文 重新编号 继续编号",
  "numbering.listMenu": "列表项",
  "numbering.menu": "编号",
  "numbering.outline": "多级编号",
  "numbering.restart": "重新从 1 开始",
} satisfies Record<keyof typeof english, string>;
