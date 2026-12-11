import type { messages as english } from "../en/checkButton";

export const messages = {
  "checkButton.cannotCheckFile": "无法核对这个文件",
  "checkButton.checkAgain": "重新核对",
  "checkButton.checking": "正在核对 {done}/{total}…",
  "checkButton.checking.uncounted": "正在核对…",
  "checkButton.failed": "核对失败",
  "checkButton.failedShort": "失败",
  "checkButton.meetingEmpty": "纪要写好后即可核对",
  "checkButton.nothingToCheck": "还没有可核对的内容",
  "checkButton.queued": "排队中…",
  "checkButton.reading": "正在读取…",
} satisfies Record<keyof typeof english, string>;
