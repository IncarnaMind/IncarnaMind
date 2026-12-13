import type { messages as english } from "../../en/agents/setup";

export const messages = {
  "agents.setup.bundle": "一键连接：打开 Claude 进行安装",
  "agents.setup.command": "复制一行命令，在终端中运行",
  "agents.setup.failed": "无法在这里完成连接。请重试，或改为手动连接。",
  "agents.setup.file": "IncarnaMind 会把自己添加到{agent}的设置中",
  "agents.setup.link": "一键连接：打开{agent}进行安装",
  "agents.setup.other": "复制设置，粘贴到你的智能体中",
  "agents.setup.parts": "在{agent}中逐项填写 IncarnaMind 给出的设置",
  "agents.setup.paste": "复制设置，粘贴到{agent}中",
} satisfies Record<keyof typeof english, string>;
