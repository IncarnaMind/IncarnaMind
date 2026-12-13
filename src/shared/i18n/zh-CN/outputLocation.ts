import type { messages as english } from "../en/outputLocation";

export const messages = {
  "outputLocation.body.tip":
    "导出的文件和任务保存的文件都放在这里。未经你同意，IncarnaMind 不会写入其他位置。",
  "outputLocation.change": "更改…",
  "outputLocation.default": "默认：新文件保存在这里。",
  "outputLocation.defaultName": "文稿 › IncarnaMind",
  "outputLocation.defaultName.other": "文档 › IncarnaMind",
  "outputLocation.failed": "无法更改：{reason}",
  "outputLocation.linked.allow": "允许在“{name}”中添加新文件",
  "outputLocation.linked.body": "除非你允许，否则不会在关联文件夹中添加新文件。",
  "outputLocation.linked.title": "在关联文件夹中添加文件",
  "outputLocation.pick.button": "选择",
  "outputLocation.pick.title": "选择新文件的保存位置",
  "outputLocation.title": "保存位置",
} satisfies Record<keyof typeof english, string>;
