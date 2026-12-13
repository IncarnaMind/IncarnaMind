import type { messages as english } from "../../en/error/files";

export const messages = {
  "error.files.linkedFolderDeclined": "你没有允许向这个关联文件夹添加文件，因此没有保存任何内容。",
  "error.files.needsAnswer": "IncarnaMind 需要先问你保存到哪里：请保持打开来回答。",
  "error.files.notChosen": "你没有选择新文件的保存位置，因此没有保存任何内容。",
  "error.files.notSaved.open": "只能打开 IncarnaMind 保存的文件。",
  "error.files.notSaved.show": "只能显示 IncarnaMind 保存的文件。",
  "error.files.notSkipped.show": "只能显示上次添加时跳过的文件。",
  "error.files.outside": "IncarnaMind 只会把新文件保存在保存位置或允许添加文件的关联文件夹中。",
  "error.files.pathRequired": "需要文件的完整路径。",
  "error.files.savedGone": "这个文件已不在原处，它被移动或删除了",
} satisfies Record<keyof typeof english, string>;
