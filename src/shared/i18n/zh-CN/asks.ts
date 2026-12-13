import type { messages as english } from "../en/asks";

export const messages = {
  "asks.call.chose": "你选择了：{choice}",
  "asks.call.separator": "、",
  "asks.call.skipped": "已跳过，按“{choice}”继续",
  "asks.call.skippedNone": "已跳过",
  "asks.call.waiting": "等你在下方回答",
  "asks.call.wrote": "“{words}”",
  "asks.continue": "继续",
  "asks.hint.many": "按数字键勾选",
  "asks.hint.one": "按数字键选择",
  "asks.less": "收起",
  "asks.more": "展开",
  "asks.other": "其他…",
  "asks.recommended": "推荐",
  "asks.skip": "跳过",
} satisfies Record<keyof typeof english, string>;
