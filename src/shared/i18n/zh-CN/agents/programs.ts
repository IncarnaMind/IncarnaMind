import type { messages as english } from "../../en/agents/programs";

export const messages = {
  "agents.customAcp.add": "添加…",
  "agents.customAcp.change": "更改命令",
  "agents.customAcp.checking": "正在检查…",
  "agents.customAcp.commandLabel": "以 ACP 模式启动该程序的命令",
  "agents.customAcp.detail": "使用任何支持 ACP 的命令行 AI。",
  "agents.customAcp.placeholder": "mytool acp",
  "agents.customAcp.problem.empty": "请输入启动该程序的命令。",
  "agents.customAcp.problem.failed": "无法启动这个程序进行检查。",
  "agents.customAcp.problem.missing": "未在这台电脑上找到“{program}”。",
  "agents.customAcp.problem.noAcp": "这个程序没有按 ACP 方式回应。",
  "agents.customAcp.problem.noSessionServer": "这个程序不支持按会话接入 IncarnaMind 的服务器。",
  "agents.customAcp.problem.shell-syntax": "请输入单个命令和参数，不要包含 Shell 运算符。",
  "agents.customAcp.problem.unterminated-quote": "请闭合命令中的引号。",
  "agents.customAcp.problem.wrongProtocol": "这个程序使用 ACP {found}，IncarnaMind 需要 ACP v1。",
  "agents.customAcp.remove": "移除",
  "agents.customAcp.title": "其他程序…",
  "agents.customAcp.use": "检查并使用",
  "agents.programs.checksOnly": "仅用于核对",
  "agents.programs.consent.antigravity":
    "笔记请求在笔记的对话里运行 Antigravity；可以直接在对话里让它核对。它可以读取你的文档并写入或编辑笔记，读取的内容会发给它的 AI 模型。",
  "agents.programs.consent.claude":
    "核对和笔记请求在后台运行 Claude Code，用你的 Claude 订阅或 API 密钥。它可以读取你的文档和笔记、写入或编辑笔记，读取的内容会发给它的 AI 模型。",
  "agents.programs.consent.codex":
    "核对和笔记请求在后台运行 Codex，用你的 ChatGPT 订阅或 API 密钥。它可以读取你的文档和笔记、写入或编辑笔记，读取的内容会发给它的 AI 模型。",
  "agents.programs.consent.copilotCli":
    "笔记请求在笔记的对话里运行 GitHub Copilot CLI；可以直接在对话里让它核对。它可以读取你的文档并写入或编辑笔记，读取的内容会发给它的 AI 模型。Copilot CLI 会在不询问的情况下运行工作文件夹内的读取、其 sql 工具、只读命令和内置 GitHub 只读工具，并在它自己的文件夹（~/.copilot，或 COPILOT_HOME 指向的文件夹）里保留会话文件，在这里删除对话不会清除它们。",
  "agents.programs.consent.gemini":
    "笔记请求在笔记的对话里运行 Gemini CLI；可以直接在对话里让它核对。它可以读取你的文档并写入或编辑笔记，读取的内容会发给它的 AI 模型。Gemini CLI 会在它自己的文件夹（~/.gemini，或 GEMINI_CLI_HOME 指向的文件夹）里保留会话文件，在这里删除对话不会清除它们。",
  "agents.programs.consent.goose":
    "笔记请求在笔记的对话里运行 Goose；可以直接在对话里让它核对。它可以读取你的文档并写入或编辑笔记，读取的内容会发给它的 AI 模型。",
  "agents.programs.consent.customAcp":
    "你选择了这个程序。笔记请求会在笔记的对话里运行它；可以直接在对话里让它核对。它可以读取你的文档并写入或编辑笔记，读取的内容会发给它的 AI 模型。",
  "agents.programs.consent.kimi":
    "笔记请求在笔记的对话里运行 Kimi Code；可以直接在对话里让它核对。它可以读取你的文档并写入或编辑笔记，读取的内容会发给它的 AI 模型。",
  "agents.programs.consent.opencode":
    "笔记请求在笔记的对话里运行 OpenCode，可读取你的文档并写入或编辑笔记。未在 OpenCode 中设置 AI 模型时，你发送的内容和它读取的内容会发往 OpenCode 自己的服务器（opencode.ai）。",
  "agents.programs.consent.qwen":
    "笔记请求在笔记的对话里运行 Qwen Code；可以直接在对话里让它核对，后台核对仅在已验证版本且有 API 密钥时可用。它可以读取你的文档并写入或编辑笔记，读取的内容会发给它的 AI 模型。",
  "agents.programs.external.configured": "已配置",
  "agents.programs.external.detail": "将 IncarnaMind 添加到 {agent} 设置并安装技能。",
  "agents.programs.external.setupButton": "在 {agent} 中配置…",
  "agents.programs.external.title": "也在 {agent} 中直接使用 IncarnaMind",
  "agents.programs.foundCount.one": "检测到 1 个",
  "agents.programs.foundCount.other": "检测到 {count} 个",
  // 设置 → AI → 本机命令行 AI 程序（勾选即用，无需安装；可选配置到程序自身）。
  "agents.programs.foundTitle": "本机已安装",
  "agents.programs.installLink": "安装",
  "agents.programs.notFoundCount.one": "1 个程序",
  "agents.programs.notFoundCount.other": "{count} 个程序",
  "agents.programs.notFoundDetail": "未在这台电脑上找到。",
  "agents.programs.notFoundTitle": "可安装",
  "agents.programs.otherAppsTitle": "其他 AI 应用",
  "agents.programs.refresh": "刷新",
  "agents.programs.refreshing": "正在刷新…",
  "agents.programs.toggleAria": "在 IncarnaMind 中使用 {agent}",
} satisfies Record<keyof typeof english, string>;
