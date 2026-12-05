import type { messages as english } from "../../en/agents/request";

export const messages = {
  "agents.request.fromUnknown":
    "找不到对应的请求续页：请不带 requestId 和 from 调用 read_request 读取待处理请求。",
  "agents.request.left":
    "未包含完整请求：还剩 {count} 个字符。调用 read_request 并把 requestId 设为“{requestId}”、from 设为 {from} 即可读取其余内容。",
  "agents.request.none":
    "IncarnaMind 中没有等你读取的请求：每条请求只能读取一次。请按用户写的内容处理。",
  "agents.request.scopeMore":
    "调用 read_request 并把 requestId 设为“{requestId}”、from 设为 {from} 查看其余内容",
} satisfies Record<keyof typeof english, string>;
