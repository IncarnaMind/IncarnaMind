import type { messages as english } from "../../en/agents/install";

export const messages = {
  "agents.install.action": "安装 Claude Code",
  "agents.install.connectYourAi": "连接你的 AI",
  "agents.install.disclosure": "从 Anthropic 下载并安装 Claude Code 到你的用户文件夹。",
  "agents.install.failed.checksum": "安装程序校验未通过。",
  "agents.install.failed.generic":
    "Anthropic 安装程序未能完成。请重试，或按 Anthropic 官方说明安装。",
  "agents.install.failed.guide": "Anthropic 安装指南 ↗",
  "agents.install.failed.localMode": "已开启“所有内容都留在这台电脑上”，未进行下载。",
  "agents.install.failed.localModeAction": "关闭并安装",
  "agents.install.failed.network": "无法连接 Anthropic 安装服务。请检查网络。",
  "agents.install.failed.retry": "重试",
  "agents.install.failed.root": "请使用普通用户账号运行 IncarnaMind 后再安装 Claude Code。",
  "agents.install.failed.signIn": "浏览器中的 Anthropic 登录没有完成。",
  "agents.install.failed.signInTitle": "无法完成 Claude Code 登录",
  "agents.install.failed.title": "无法安装 Claude Code",
  "agents.install.failed.unsupported":
    "Anthropic 安装程序不支持此电脑。请按 Anthropic 官方说明安装。",
  "agents.install.jobs.detail": "需要这台电脑上的 Claude Code 或 Codex。",
  "agents.install.jobs.title": "后台核对笔记",
  "agents.install.noPlan.keepAsking.desktop": "继续通过桌面应用提问",
  "agents.install.noPlan.keepAsking.named": "继续通过 {agent} 提问",
  "agents.install.noPlan.title": "你当前的 Anthropic 套餐不包含 Claude Code。",
  "agents.install.noPlan.tryOther": "换一个账号",
  "agents.install.progress.cancel": "取消",
  "agents.install.progress.detail":
    "正在运行 Anthropic 安装程序并安装到 {directory}，通常不到一分钟。",
  "agents.install.progress.title": "正在安装 Claude Code…",
  "agents.install.settings.detail": "从 Anthropic 下载并安装 Claude Code 到你的用户文件夹。",
  "agents.install.settings.title": "Claude Code",
  "agents.install.short": "安装",
  "agents.install.signIn.detail": "Claude Code 已安装。请在浏览器中完成 Anthropic 登录。",
  "agents.install.signIn.done": "我已登录",
  "agents.install.signIn.notYet": "尚未检测到登录完成。请在浏览器中完成登录后重试。",
  "agents.install.signIn.reopen": "重新打开登录页",
  "agents.install.signIn.title": "请在浏览器中登录 Claude Code",
} satisfies Record<keyof typeof english, string>;
