import type { messages as english } from "../../en/agents/settings";

export const messages = {
  "agents.settings.connectAnother": "连接其他智能体\u2026",
  "agents.settings.connectButton": "连接",
  "agents.settings.connectFirst": "连接智能体\u2026",
  "agents.settings.connectNamed": "连接 {agent}",
  "agents.settings.disconnectAll": "全部断开…",
  "agents.settings.disconnectAll.ask":
    "断开全部 {count} 个？它们在 IncarnaMind 中写下的内容会保留。",
  "agents.settings.disconnectAll.confirm": "全部断开",
  "agents.settings.disconnectAll.keep": "保留",
  "agents.settings.help": "分步说明",
  "agents.settings.intro": "让你常用的 AI 工具读取你的文档。",
  "agents.settings.listFailed": "无法列出可连接的智能体",
  "agents.settings.paused": "你的 AI 已暂停：已开启“所有内容都留在这台电脑上”。",
  "agents.settings.paused.open": "在“限制”中更改 ›",
  "agents.settings.readFailed": "无法读取你的 AI 的连接",
  "agents.settings.repairAll": "全部修复（{count} 个）",
  "agents.settings.settingsLeft":
    "已断开{agent}。{path} 中仍有 IncarnaMind 的设置，可在该文件中删除。",
  "agents.settings.skillLeft": "已断开{agent}。因为你改过技能文件，它仍保留在 {path}。",
  "agents.settings.switch": "连接 AI 智能体",
  "agents.settings.switch.off": "已关闭：任何智能体都无法读取你的文档。",
  "agents.settings.switch.on": "已开启：IncarnaMind 打开时，各智能体可读取你共享给它的内容。",
} satisfies Record<keyof typeof english, string>;
