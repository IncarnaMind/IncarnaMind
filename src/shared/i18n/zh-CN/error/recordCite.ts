import type { messages as english } from "../../en/error/recordCite";

export const messages = {
  "error.recordCite.choiceInvalid": "所选文档的信息不完整，请重新选择。",
  "error.recordCite.documentGone": "所选文档已不可用。请重新核对引用，再选择当前文档。",
  "error.recordCite.modelNotReady": "核对此引用的模型尚未就绪。请在“设置 › AI”中处理后重试。",
  "error.recordCite.needsAi": "核对此引用需要你的 AI。连接你的 AI 后，再核对一次笔记。",
  "error.recordCite.notFound": "这次核对中找不到该记录引用，请重新核对这句话。",
  "error.recordCite.spanInvalid": "引用的位置无效，请重新核对这句话。",
  "error.recordCite.unresolved": "无法确定引用来源，请选择其他文档或检查该引用。",
} satisfies Record<keyof typeof english, string>;
