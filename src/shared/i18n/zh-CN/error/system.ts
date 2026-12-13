import type { messages as english } from "../../en/error/system";

export const messages = {
  "error.system.busy": "另一个程序正在使用 IncarnaMind 的数据。",
  "error.system.corrupt": "IncarnaMind 的数据已损坏。",
  "error.system.dataFolder": "IncarnaMind 无法打开数据文件夹。",
  "error.system.diskError": "磁盘无法写入。",
  "error.system.exists": "已有同名的文件或文件夹。",
  "error.system.fileBusy": "有文件已在另一个程序中打开，请先关闭它再重试。",
  "error.system.full": "磁盘已满。",
  "error.system.gone": "这个文件或文件夹已不存在。",
  "error.system.isFolder": "已有同名的文件夹。",
  "error.system.nameTooLong": "文件名太长，文件系统无法使用。",
  "error.system.notAllowed": "IncarnaMind 没有权限修改这个文件或文件夹。",
  "error.system.otherDevice": "无法把文件写入那个文件夹。",
  "error.system.tooBig": "文件太大，这个文件夹放不下。",
  "error.system.tooManyFiles": "这台电脑打开的文件太多了。",
} satisfies Record<keyof typeof english, string>;
