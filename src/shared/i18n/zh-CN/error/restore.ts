import type { messages as english } from "../../en/error/restore";

export const messages = {
  "error.restore.deletedPermanently": "“{name}”已彻底删除，无法恢复。",
  "error.restore.documentBack": "“{name}”已重新加入资料库，无法恢复。",
  "error.restore.documentGone": "这个文档已删除，请先恢复。",
  "error.restore.expired": "“{name}”已删除超过 {days} 天，无法恢复。",
  "error.restore.folderGone": "文件夹“{name}”已删除，请先恢复。",
  "error.restore.folderLimit": "资料库最多可有 100 个文件夹，请先删除一个，再恢复。",
  "error.restore.folderNameTaken": "已有同名文件夹“{name}”，请先将其重命名，再恢复。",
  "error.restore.notDeleted": "“{name}”尚未删除，无法彻底删除。",
  "error.restore.tagGone": "标签“{name}”已删除，请先恢复。",
  "error.restore.tagNameTaken": "已有同名标签“{name}”，请先将其重命名，再恢复。",
  "error.restore.unknown": "回收站中没有这一项。",
  "error.restore.unlinked": "“{name}”所在的关联文件夹已移除，无法恢复。",
} satisfies Record<keyof typeof english, string>;
