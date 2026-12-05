import type { messages as english } from "../../en/error/approval";

export const messages = {
  "error.approval.commandOnce": "命令只能逐次允许，不能设为始终允许。",
  "error.approval.riskNotAccepted": "总是运行技能脚本之前，先确认风险提示。",
} satisfies Record<keyof typeof english, string>;
