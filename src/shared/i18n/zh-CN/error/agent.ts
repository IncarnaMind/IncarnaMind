import type { messages as english } from "../../en/error/agent";

export const messages = {
  "error.agent.askRequest": "无法读取这个交给智能体的请求。",
  "error.agent.cantAsk": "这个智能体现在无法读取这篇笔记。",
  "error.agent.cantAskNamed": "{agent} 现在无法读取这篇笔记。",
  "error.agent.cantAskCanvas": "这个智能体现在无法读取这个页面。",
  "error.agent.cantAskDocument": "这个智能体现在无法读取这个文档。",
  "error.agent.cantOrganize": "这个智能体无法访问这些文档：请在“设置 › AI”中查看共享的文件夹。",
  "error.agent.enabledChoice": "是否开启程序必须是 true 或 false。",
  "error.agent.keyUnreadable": "无法读取这个智能体的密钥。先断开连接，再重新连接。",
  "error.agent.meetingUnavailable": "这场会议的转写稿暂时无法读取。",
  "error.agent.nameEmpty": "输入智能体的名称。",
  "error.agent.nameTaken": "已有名为“{name}”的智能体。",
  "error.agent.nameTooLong": "智能体名称不能超过 {max} 个字符。",
  "error.agent.noFolders": "至少选择一个文件夹，供智能体读取。",
  "error.agent.notConnected": "这个智能体尚未连接。",
  "error.agent.notConnectedNamed": "{agent} 尚未连接。",
  "error.agent.proposeChoice": "是否允许智能体提出修改，必须是 true 或 false。",
  "error.agent.selectionTooLong": "文字太多，无法一次交给你的 AI。少选一些再试。",
  "error.agent.socketTooLong":
    "路径太长，智能体无法连接到 IncarnaMind：请改用更短的数据文件夹或临时文件夹。",
  "error.agent.socketUnavailable":
    "智能体无法在 {path} 连接到 IncarnaMind：请关闭另一个 IncarnaMind，或检查该位置的权限。",
  "error.agent.socketUntrusted":
    "智能体无法连接到 IncarnaMind：{path} 并非仅限当前账号使用。请修正它的权限或移除它。",
  "error.agent.undoChanged": "{path} 之后已有改动，IncarnaMind 未作更改。",
  "error.agent.unknownProgram": "未知的命令行 AI 程序。",
} satisfies Record<keyof typeof english, string>;
