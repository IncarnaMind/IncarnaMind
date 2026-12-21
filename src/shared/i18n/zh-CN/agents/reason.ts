import type { messages as english } from "../../en/agents/reason";

export const messages = {
  "agents.reason.changed": "它读取后笔记有了改动",
  "agents.reason.chat-not-ready": "没有可用的 AI 模型",
  "agents.reason.consent": "它未获允许",
  "agents.reason.failed": "出了点问题",
  "agents.reason.files-clear-failed": "未能清除对话中的文档副本",
  "agents.reason.invalid": "IncarnaMind 无法读取这个请求",
  "agents.reason.local-mode": "所有内容都留在这台电脑上",
  "agents.reason.no-folders": "它没有可读取的文件夹",
  "agents.reason.no-python": "这台电脑无法为它运行代码",
  "agents.reason.not-found": "它的文件夹中没有相应内容",
  "agents.reason.not-read": "文档未读取",
  "agents.reason.off": "智能体连接已关闭",
  "agents.reason.outside-scope": "文件夹未共享给它",
  "agents.reason.read-only": "它只能读取",
  "agents.reason.repeated": "同一份核对结果两次未能通过",
  "agents.reason.too-many": "已达到一小时内的上限",
  "agents.reason.unpaired": "它未连接",
  "agents.reason.waiting": "有段落的修订待处理",
} satisfies Record<keyof typeof english, string>;
