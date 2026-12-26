import type { messages as english } from "../en/run";

export const messages = {
  "run.notChecked.cost-cap": "未核对：已达花费上限",
  "run.notChecked.plan-limit": "未核对：已达订阅用量上限",
  "run.stopped.cancelled": "已停止",

  "run.stopped.cost-cap": "没有发送任何内容：这可能会超出你的每月上限",
  "run.stopped.plan-limit": "已达到订阅用量上限",
  "run.stopped.tryAfter": "{time} 后可重试",
} satisfies Record<keyof typeof english, string>;
