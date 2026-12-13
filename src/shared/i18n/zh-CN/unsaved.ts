import type { messages as english } from "../en/unsaved";

export const messages = {
  "unsaved.details.busy": "请关闭另一个程序。",
  "unsaved.details.full": "请腾出磁盘空间。",
  "unsaved.details.io": "请检查磁盘是否已连接且工作正常。",
  "unsaved.details.other": "如果重试仍不行，请另存一份这篇笔记。",
  "unsaved.details.readOnly": "请检查 IncarnaMind 是否有权写入数据文件夹。",
  "unsaved.lost": "IncarnaMind 关闭前有 {count} 处改动没能保存",
  "unsaved.lost.one": "IncarnaMind 关闭前有 1 处改动没能保存",
  "unsaved.notice": "最近的改动没能保存：{reason}。请先不要关闭 IncarnaMind",
  "unsaved.reason.busy": "另一个程序正在使用 IncarnaMind 的数据",
  "unsaved.reason.full": "磁盘已满",
  "unsaved.reason.io": "磁盘无法写入",
  "unsaved.reason.other": "数据无法写入",
  "unsaved.reason.readOnly": "IncarnaMind 无权写入它的数据文件夹",
  "unsaved.saveCopy": "另存一份…",
  "unsaved.saveCopy.title": "另存一份这篇笔记",
  "unsaved.tryAgain": "重试",
} satisfies Record<keyof typeof english, string>;
