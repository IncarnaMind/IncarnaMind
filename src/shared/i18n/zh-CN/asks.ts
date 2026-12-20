import type { messages as english } from "../en/asks";

export const messages = {
  "asks.call.chose": "你选择了：{choice}",
  "asks.call.separator": "、",
  "asks.call.skipped": "已跳过，按“{choice}”继续",
  "asks.call.skippedNone": "已跳过",
  "asks.call.waiting": "等你在下方回答",
  "asks.call.wrote": "“{words}”",
} satisfies Record<keyof typeof english, string>;
