import type { messages as english } from "../../en/agents/done";

export const messages = {
  "agents.done.bundle": "已打开 Claude：在其中点击“安装”完成连接。",
  "agents.done.bundleRotated": "请安装刚打开的文件；旧安装现已停用。",
  "agents.done.command": "粘贴到终端中运行。",
  "agents.done.copied": "已复制。{instruction}",
  "agents.done.link": "已打开{agent}：在其中点击“安装”完成连接。",
  "agents.done.paste.codebuddy":
    "在 CodeBuddy 中点击设置按钮，进入 MCP 标签页，添加 MCP，粘贴后保存。",
  "agents.done.paste.copilot-cli":
    "存为 ~/.copilot/mcp-config.json（或 $COPILOT_HOME），已有则将 incarnamind 加到 mcpServers。",
  "agents.done.paste.devin":
    "在 Devin Desktop 中：Customize › MCPs › This computer，把它加到 mcpServers 下。",
  "agents.done.paste.goose":
    "在 Goose 中运行 goose configure，添加命令行扩展，按“技术细节”逐项填写。",
  "agents.done.paste.kilo-code":
    "在 Kilo Code 中：Settings › MCP › Add Server › Local (stdio)，按“技术细节”逐项填写。",
  "agents.done.paste.minimax-code":
    "在 MiniMax Code 中：插件管理 › MCP Servers › JSON，粘贴后保存。",
  "agents.done.paste.qoder":
    "在 Qoder 中：Qoder IDE Settings › MCP › My Servers › + Add，加到打开的文件里并保存。",
  "agents.done.paste.trae": "在 Trae 中打开“设置 › MCP”，选择“添加 › 手动添加”，粘贴后点击“确认”。",
  "agents.done.paste.zed":
    "在 Zed 中：Settings › AI › MCP Servers › Add Server › Add Local Server，替换示例内容。",
  "agents.done.settings": "在{agent}中把它添加为新的服务器，然后重新启动它。",
  "agents.done.settings.other": "在智能体添加服务器的地方粘贴，然后重新启动它。各项见“技术细节”。",
  "agents.done.undo": "撤销",
  "agents.done.unreadable": "无法读取{agent}的设置文件。设置已复制：请粘贴到 {path} 中。",
  "agents.done.unreadable.command": "无法修改{agent}的设置文件。命令已复制：请在终端中运行。",
  "agents.done.unreadable.command.manual":
    "无法修改{agent}的设置文件。请复制并在终端中运行下面的命令。",
  "agents.done.unreadable.manual":
    "无法读取{agent}的设置文件。请复制下面的设置并粘贴到 {path} 中。",
  "agents.done.wrote": "已添加到{agent}的设置中。在{agent}中开始一个新会话即可使用。",
  "agents.done.wrote.codex":
    "在{agent}中开始新对话；它询问是否交付文件时，选“Allow for this session”。",
} satisfies Record<keyof typeof english, string>;
