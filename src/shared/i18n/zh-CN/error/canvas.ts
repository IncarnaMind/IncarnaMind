import type { messages as english } from "../../en/error/canvas";

export const messages = {
  "error.canvas.notFound": "这个页面不存在或已删除。",
  "error.canvas.versionNotFound": "这个页面的这一版本不存在。",
} satisfies Record<keyof typeof english, string>;
