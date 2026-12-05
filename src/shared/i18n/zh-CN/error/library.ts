import type { messages as english } from "../../en/error/library";

export const messages = {
  "error.library.autoNotLocal": "自动分类必须在这台电脑上运行。",
  "error.library.cantPropose": "整理所用的模型无法为文件夹命名。先新建文件夹，或连接你的 AI。",
  "error.library.classifierModel": "选择已连接的提供商和模型。",
  "error.library.flow": "这不是打标签、整理或页面图片的数据流。",
  "error.library.localModelMissing": "输入本地服务器和分类模型。",
  "error.library.noClassifier": "先选择分类模型。",
  "error.library.noFolders": "先新建或选择文件夹。",
  "error.library.ollamaNotLocal": "Ollama 分类模型必须在这台电脑上运行。",
  "error.library.projectUndo": "无法撤销：不知道这些文档原先所在的文件夹。请手动移回。",
  "error.library.scanImagesOff":
    "这份扫描件没有文字，页面图片不会发送给 {service}。允许后才能整理。",
} satisfies Record<keyof typeof english, string>;
