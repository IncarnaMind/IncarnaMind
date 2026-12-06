import type { messages as english } from "../en/fileWrite";

export const messages = {
  "fileWrite.linked.allow": "允许",
  "fileWrite.linked.body":
    "IncarnaMind 目前不会向“{folder}”添加文件。要把“{name}”保存到这里，并允许今后添加新文件吗？",
  "fileWrite.linked.deny": "不允许",
  "fileWrite.linked.note": "你可以在设置 › 通用中更改。",
  "fileWrite.linked.safe":
    "不会删除你的文件；只有你亲手编辑或确认 AI 修改时才改动，可一步恢复原样。",
  "fileWrite.linked.title": "在“{folder}”中添加文件？",
  "fileWrite.location.cancel": "取消",
  "fileWrite.location.choose": "另选文件夹…",
  "fileWrite.location.failed": "无法使用这个文件夹：{reason}",
  "fileWrite.location.missing": "无法把“{name}”保存到“{folder}”：IncarnaMind 无法创建这个文件夹。",
  "fileWrite.location.notWritable": "无法把“{name}”保存到“{folder}”：IncarnaMind 无权写入。",
  "fileWrite.location.title": "新文件保存到哪里？",
} satisfies Record<keyof typeof english, string>;
