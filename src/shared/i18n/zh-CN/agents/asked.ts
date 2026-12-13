import type { messages as english } from "../../en/agents/asked";

export const messages = {
  "agents.asked.again": "再问一次",
  "agents.asked.changing": "{agent}正在修改你选中的文字。",
  "agents.asked.checkAgain": "重新核对",
  "agents.asked.checking": "{agent}正在核对这篇笔记。",
  "agents.asked.queued": "{agent}完成当前请求后开始核对。",
  "agents.asked.checking.file": "{agent}正在核对这个文件。",
  "agents.asked.checking.item": "{agent}正在核对这份内容。",
  "agents.asked.copied": "已为{agent}复制：粘贴到那里并发送请求。",
  "agents.asked.opened": "已交给{agent}：在那里发送请求即可。",
  "agents.asked.organizing": "{agent}正在整理文档。",
  "agents.asked.problem.isolation.apiKey": "{agent} 尝试执行这次请求以外的操作，已停止。",
  "agents.asked.problem.signed-out.apiKey":
    "{agent} 在这里没有配置 API 密钥。检查它的设置后再试一次。",
  "agents.asked.problem.timeout": "{agent} 超过 30 分钟仍未完成，核对已停止。再试一次。",
  "agents.asked.quiet": "{agent}还没有动静。请发送请求，或再问一次。",
  "agents.asked.short.asked": "已交给{agent}",
  "agents.asked.short.failed": "{agent}已停止",
  "agents.asked.short.quiet": "{agent}还没有动静",
  "agents.asked.short.unavailable": "无法核对",
  "agents.asked.short.unkept": "部分未核对",
  "agents.asked.short.working": "{agent}正在核对",
  "agents.asked.stop": "停止",
  "agents.asked.tryAgain": "重试",
} satisfies Record<keyof typeof english, string>;
