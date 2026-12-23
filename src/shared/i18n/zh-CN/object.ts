import type { messages as english } from "../en/object";

export const messages = {
  "object.copy": "复制",
  "object.citedIn": "{count}\u00a0篇笔记引用了它",
  "object.citedIn.one": "1\u00a0篇笔记引用了它",
  "object.citedIn.several": "{count}\u00a0篇笔记引用了它们",
  "object.citedIn.several.one": "1\u00a0篇笔记引用了它们",
  "object.deleted": "已将“{name}”移到回收站",
  "object.deleted.documents": "已将 {count} 个文档移到回收站",
  "object.deleted.folderKeeps": "{said}，其中的 {inside}仍在“全部”中",
  "object.deleted.folderKeeps.both": "{first}和 {second}",
  "object.deleted.folderKeeps.one": "{said}，其中的 {inside}仍在“全部”中",
  "object.deleted.items": "已将 {count} 项移到回收站",
  "object.deleting.count": "正在将 {count} 项移到回收站…",
  "object.deleting.documents": "正在将 {count} 个文档移到回收站…",
  "object.removed.keepsFile": "已从 IncarnaMind 中移除“{name}”，文件仍在“{folder}”中。",
  "object.removed.keepsFile.cited":
    "已从 IncarnaMind 中移除“{name}” · {cited}，文件仍在“{folder}”中。",
  "object.renamed": "已重命名为“{name}”",
  "object.restored": "已恢复“{name}”",
  "object.restored.count": "已恢复 {count} 项",
  "object.restoredTo": "已将“{name}”恢复到“{folder}”",
  "object.restoring.count": "正在恢复 {count} 项…",
  "object.withCitedIn": "{said} · {cited}",
} satisfies Record<keyof typeof english, string>;
