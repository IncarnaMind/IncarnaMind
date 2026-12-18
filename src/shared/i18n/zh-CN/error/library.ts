import type { messages as english } from "../../en/error/library";

export const messages = {
  "error.library.classifierModel": "选择已连接的提供商和模型。",
  "error.library.projectUndo": "无法撤销：不知道这些文档原先所在的文件夹。请手动移回。",
} satisfies Record<keyof typeof english, string>;
