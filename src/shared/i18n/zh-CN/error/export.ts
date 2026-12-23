import type { messages as english } from "../../en/error/export";

export const messages = {
  "error.export.checkComments": "无法读取这个核对批注的选择。",
  "error.export.choice": "{name} 只能是 true 或 false。",
  "error.export.citationPlace": "citationPlace 只能是“footnotes”或“list”。",
  "error.export.cleanCopy.someoneElses":
    "这篇笔记来自别人的 Word 文件，导出时需要显示你的修改。请改为导出 Word。",
  "error.export.restore.changed": "“{name}”写入后又被修改过，因此没有恢复。",
  "error.export.restore.copyGone": "副本已被删除，没有可恢复的内容。",
  "error.export.restore.nothing": "“{name}”没有可以恢复的内容。",
  "error.export.fileChanged": "“{name}”在核对之后又保存过。请重新核对，然后再导出。",
  "error.export.rewrite.gone": "“{name}”已不在保存的位置。请重新导出这篇笔记。",
  "error.export.rewrite.locked":
    "无法修改“{name}”：可能是只读的，或在其他应用中打开。请关闭它，或重新导出。",
  "error.export.rewrite.notSaved": "无法重写“{name}”：请重新导出这篇笔记。",
  "error.export.rewrite.notThisNote": "这个文件不是从这篇笔记导出的，这篇笔记无法重写它。",
  "error.export.notes": "IncarnaMind 无法识别要导出哪些笔记。",
  "error.export.textOnly": "保留为文字的文档必须以文档 ID 列表的形式给出。",
  "error.export.theirChanges": "theirChanges 只能是“shown”或“accepted”。",
  "error.export.wordImporting": "这个笔记还在从 Word 文件导入。等导入完成后再导出。",
  "error.export.wordPackageMissing":
    "导入这个笔记时用的 Word 文件已不在 IncarnaMind 的数据文件夹里。请改为导出其他格式。",
  "error.export.withoutSources": "这篇笔记的引用写有你的文档名，无法保存为不含引文和文档名的版本。",
} satisfies Record<keyof typeof english, string>;
