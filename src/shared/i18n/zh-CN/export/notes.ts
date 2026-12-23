import type { messages as english } from "../../en/export/notes";

export const messages = {
  "export.notes.all": "导出全部笔记…",
  "export.notes.close": "完成",
  "export.notes.done.one": "已导出 1 篇笔记",
  "export.notes.done.other": "已导出 {count} 篇笔记",
  "export.notes.each": "每篇笔记一个文件，文件夹与 IncarnaMind 中的一致。",
  "export.notes.failed.each": "{name}：{reason}",
  "export.notes.failed.one": "1 篇笔记未能导出",
  "export.notes.failed.other": "{count} 篇笔记未能导出",
  "export.notes.folderName": "笔记 {date}",
  "export.notes.menu.one": "导出 1 篇笔记…",
  "export.notes.menu.other": "导出 {count} 篇笔记…",
  "export.notes.none": "没有导出任何笔记",
  "export.notes.running": "正在导出第 {done} 篇，共 {count} 篇…",
  "export.notes.start": "导出",
  "export.notes.stop": "停止",
  "export.notes.stopped": "已停止，完成了 {count} 篇中的 {done} 篇。",
  "export.notes.title.one": "导出 1 篇笔记",
  "export.notes.title.other": "导出 {count} 篇笔记",
} satisfies Record<keyof typeof english, string>;
