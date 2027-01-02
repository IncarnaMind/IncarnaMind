import type { messages as english } from "../../en/error/canvas";

export const messages = {
  "error.canvas.exportFailed": "目前无法导出这个页面，请重试。",
  "error.canvas.exportNotReady": "这个页面还没打开，请稍后重试。",
  "error.canvas.exportTimeout": "这个页面 30 秒内没有响应，请重试。",
  "error.canvas.notFound": "这个页面不存在或已删除。",
  "error.canvas.versionNotFound": "这个页面的这一版本不存在。",
} satisfies Record<keyof typeof english, string>;
