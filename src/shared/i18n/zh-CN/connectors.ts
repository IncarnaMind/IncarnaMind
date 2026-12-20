import type { messages as english } from "../en/connectors";

export const messages = {
  "connectors.call.arguments": "发送的参数",
  "connectors.call.details": "发送了什么",
  "connectors.call.done": "已调用 {connector}：{tool}",
  "connectors.call.failed": "无法调用 {connector}：{tool}",
  "connectors.call.running": "正在调用 {connector}：{tool}…",
} satisfies Record<keyof typeof english, string>;
