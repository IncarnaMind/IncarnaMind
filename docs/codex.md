# Connect Codex

[All agents](agents.md) · [简体中文](#简体中文)

[All agents](agents.md) covers what is shared across agents (scope, privacy, stopping). This page covers Codex (the command-line program) and ChatGPT (the desktop app), which share `~/.codex/config.toml`.

## Ask in a Note

1. Open **Settings → AI**. Under **Your AI** → **On this computer**, turn on Codex.
2. Open any Note and ask at the bottom. No settings file is written.

## Also use IncarnaMind from Codex or ChatGPT itself

1. In **Settings → AI**:
   - With Codex installed: turn on Codex, open **Also use IncarnaMind from Codex itself**, and click **Set up in Codex…**.
   - With the ChatGPT desktop app (without Codex): click **ChatGPT → Connect** (open **Connect an agent…** or **Connect another agent…** if folded).
   Pick what it may read (**All my Documents and notes, and what I add later** or **Choose Folders**), then click **Allow and connect** (or **Connect anyway** if not found).
2. IncarnaMind updates `~/.codex/config.toml` (keeping other servers) and installs `~/.agents/skills/incarnamind/SKILL.md`. **Undo** reverts both while unchanged.
3. Start a new session. In Codex, run `codex mcp list` or `/mcp` to check.
4. Ask: “Using IncarnaMind, what do my Documents say about the cancellation period? Cite the passages and check your citations.” Ask it to show one in IncarnaMind.

When Codex asks to hand a file to IncarnaMind, choose **Allow for this session** or **Allow**. For a custom config directory, copy from **Details for technical users** and keep the credential private.

## Disconnect

Turn off Codex under **On this computer** to stop using it in Notes. Click **Settings → AI → Disconnect** to revoke the key, close connections, and remove the entry and unmodified Skill. Remove a remaining client entry with `codex mcp remove incarnamind` (does not revoke the pairing).

If a call fails, see [If something goes wrong](agents.md#if-something-goes-wrong). [Codex's MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) covers its stdio config.

## 简体中文

[所有智能体](agents.zh-CN.md)说明共用部分（范围、隐私与停止）。本页写 Codex（命令行程序）和 ChatGPT（桌面应用）特有的内容，两者共用 `~/.codex/config.toml`。

### 在笔记里提问

1. 打开“设置 → AI”，在“你的 AI”→“本机已安装”下打开 Codex 的开关。
2. 打开任意笔记在底部提问，不写入配置文件。

### 也在 Codex 或 ChatGPT 中直接使用 IncarnaMind

1. 在“设置 → AI”中：
   - 已安装 Codex：打开 Codex 开关，展开“也在 Codex 中直接使用 IncarnaMind”，点“在 Codex 中配置…”。
   - 仅用 ChatGPT 桌面应用：点“ChatGPT”旁的“连接”（列表收起时，先点“连接智能体…”或“连接其他智能体…”）。
   选择读取范围（“我的全部文档和笔记，包括以后添加的”或“选择文件夹”），点“允许并连接”（未检测到时显示“仍然连接”）。
2. IncarnaMind 更新 `~/.codex/config.toml`（保留其他服务）并安装 `~/.agents/skills/incarnamind/SKILL.md`，未改动时可点“撤销”。
3. 新开会话；在 Codex 中运行 `codex mcp list` 或 `/mcp` 检查。
4. 可以问：“用 IncarnaMind 查一下，我的文档中如何规定取消期限？请给出引用并核对。”再让它在 IncarnaMind 中打开引用。

Codex 询问把文件交给 IncarnaMind 时，选 **Allow for this session（允许本次会话）** 或 **Allow（允许）**。自定义配置目录时，从“技术细节”复制并保管好凭据。

关闭“本机已安装”下的 Codex 开关可停止在笔记中使用。点“断开连接”可立即撤销权限、关闭连接并移除未改动的配置项和技能。残留条目可用 `codex mcp remove incarnamind` 移除（不撤销配对）。

异常见[遇到问题时](agents.zh-CN.md#遇到问题时)。
