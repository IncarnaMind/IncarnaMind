import type { messages as english } from "../../en/export/change";

export const messages = {
  "export.change.command": "更改导出的选项",
  "export.change.command.keywords": "导出 更改 脚注 列在文末 标出 AI 生成的文字 选项",
  "export.change.deleted": "删除：{author}，{date}",
  "export.change.deleted.noDate": "删除：{author}",
  "export.change.incarnaMind": "IncarnaMind",
  "export.change.inserted": "插入：{author}，{date}",
  "export.change.inserted.noDate": "插入：{author}",
  "export.change.replaced": "替换：{author}，{date}",
  "export.change.replaced.noDate": "替换：{author}",
  "export.change.someone": "未知作者",
} satisfies Record<keyof typeof english, string>;
