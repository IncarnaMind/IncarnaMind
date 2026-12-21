import type { messages as english } from "../en/approvals";

export const messages = {
  "approvals.answer.waiting": "等待你的批准",
  "approvals.call.allowed": "经你批准，已调用 {connector}：{tool}",
  "approvals.call.denied": "未允许：{connector}：{tool}",
  "approvals.call.notSent": "未发送",
  "approvals.call.waiting": "等待你的批准：{connector}：{tool}",
} satisfies Record<keyof typeof english, string>;
