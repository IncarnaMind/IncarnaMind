import type { messages as english } from "../../en/error/folder";

export const messages = {
  "error.folder.insideItself": "文件夹不能放进它自己或其子文件夹中。",
  "error.folder.keepInside": "keepInside 必须是 true 或 false。",
  "error.folder.lengths": "名称需为 1–100 个字符，描述最多 500 个字符。",
  "error.folder.limit": "资料库最多可以有 100 个文件夹。",
  "error.folder.nameAndDescription": "输入文件夹名称和描述。",
  "error.folder.nameTaken": "已有同名的文件夹。",
  "error.folder.notFiled":
    "未新建任何内容：这项工作只在所在文件夹内进行，但现在找不到该文件夹。笔记没有变化。",
  "error.folder.notFound": "这个文件夹不存在或已删除。",
  "error.folder.parentId": "请为这个文件夹选择文件夹或顶层。",
  "error.folder.wall": "只在本文件夹内工作。",
  "error.folder.wallMove":
    "未移动：只在本文件夹内工作的文件夹，助手不能移入或移出其中的内容。你仍可以自己移动。",
} satisfies Record<keyof typeof english, string>;
