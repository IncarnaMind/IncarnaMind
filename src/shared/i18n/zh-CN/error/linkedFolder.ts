import type { messages as english } from "../../en/error/linkedFolder";

export const messages = {
  "error.linkedFolder.inData": "这是 IncarnaMind 自己的文件夹或其子文件夹，请选择你自己的文件夹。",
  "error.linkedFolder.keep": "IncarnaMind 无法确定要保留哪些文档。",
  "error.linkedFolder.notFound": "这个关联文件夹不存在或已移除。",
  "error.linkedFolder.notThis": "这个文件夹中没有“{name}”的文件。请选择存放这些文件的文件夹。",
  "error.linkedFolder.overlaps": "这个文件夹与某个关联文件夹重叠。请选择“{name}”现在所在的文件夹。",
  "error.linkedFolder.taken": "“{file}”已在 IncarnaMind 中。先删除它，再定位文件夹。",
} satisfies Record<keyof typeof english, string>;
