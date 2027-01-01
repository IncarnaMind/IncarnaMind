# Connect Claude Code

[All agents](agents.md) · [简体中文](#简体中文)

[All agents](agents.md) covers what is the same for every agent: the folders you share, what an agent can read, what leaves your computer, and how to stop. This page has only what is specific to Claude Code.

## Ask in a Note

1. Open **Settings → AI**. Under **Your AI** → **On this computer**, turn on the **Claude Code** switch.
2. Open any Note and ask at the bottom. IncarnaMind writes no settings file for this.

## Also use IncarnaMind from Claude Code itself

1. Keep IncarnaMind open. Under **On this computer**, turn on **Claude Code**, open **Also use IncarnaMind from Claude Code itself**, and click **Set up in Claude Code…** (if Claude Code wasn't found on this computer, click **Claude Code → Connect** under **Your AI**). **All my Documents and notes, and what I add later** is selected by default; use **Choose Folders** to limit it. Click **Allow and connect** (or **Connect anyway** if not found). What it adds is under **Details**.
2. IncarnaMind adds `incarnamind` under `mcpServers` in `~/.claude.json` without reading your sign-in, keeps a backup at `~/.claude.json.incarnamind-backup` until disconnect, and installs `~/.claude/skills/incarnamind/SKILL.md`. Existing entries and symlinks stay intact. If the file holds comments or numbers JSON can't preserve, IncarnaMind leaves it alone and copies a setup command for Terminal (PowerShell on Windows). The entry holds the pairing credential, so keep the file private.
3. Start a new Claude Code session so `/mcp` lists `incarnamind`.
4. Ask: “Using IncarnaMind, what do my Documents say about the cancellation period? Cite the passages and check your citations.” Ask Claude Code to show one in IncarnaMind to inspect the original.

**Keep everything on this computer** pauses Claude Code even on a local model.

## Disconnect

Turn off the switch under **On this computer** to stop using Claude Code in Notes. To remove the settings entry too, click **Settings → AI → Disconnect**: it revokes the pairing at once, removes `incarnamind` from `~/.claude.json`, deletes the backup and removes the unmodified Skill. If you connected with a command, also run `claude mcp remove --scope user incarnamind`. Removing the client entry alone does not revoke the pairing.

If the connection fails, see [If something goes wrong](agents.md#if-something-goes-wrong).

[Claude Code's MCP documentation](https://code.claude.com/docs/en/mcp) describes client configuration and `/mcp`.

## 简体中文

[所有智能体](agents.zh-CN.md)说明各智能体相同的部分：共享哪些文件夹、它能读取什么、哪些内容会离开你的电脑，以及如何停止。本页只写 Claude Code 特有的内容。

### 在笔记里提问

1. 打开“设置 → AI”。在“你的 AI”的“本机已安装”下，打开 Claude Code 的开关。
2. 打开任意笔记，在底部直接提问。此方式不写入配置文件。

### 也在 Claude Code 中直接使用 IncarnaMind

1. 保持 IncarnaMind 打开。在“本机已安装”中打开 Claude Code 的开关后，展开“也在 Claude Code 中直接使用 IncarnaMind”，点击“在 Claude Code 中配置…”（若未检测到该程序，请在“你的 AI”中点击 Claude Code 旁的“连接”）。默认选中“我的全部文档和笔记，包括以后添加的”；要限定范围，点“选择文件夹”。点击“允许并连接”（未检测到时显示“仍然连接”）。要添加的内容在“详情”里。
2. IncarnaMind 会在 `~/.claude.json` 的 `mcpServers` 下添加 `incarnamind`（不读取登录凭据），在旁边保留备份 `~/.claude.json.incarnamind-backup` 直到断开，并安装 `~/.claude/skills/incarnamind/SKILL.md`。原有内容和符号链接保持不变；若文件含注释或无法精确保存的数字，则不改文件而复制终端命令（Windows 用 PowerShell）。该项包含配对凭据，请妥善保管。
3. 新开一个 Claude Code 会话，用 `/mcp` 检查 `incarnamind` 是否已连接。
4. 可以问：“用 IncarnaMind 查一下，我的文档中如何规定取消期限？请给出引用并核对。”再让它在 IncarnaMind 中打开引用。

开启“所有内容都留在这台电脑上”会暂停 Claude Code，即使它使用本地模型。

关闭“本机已安装”中的开关可停止在笔记中使用。如需移除配置条目，在“设置 → AI”中点击“断开连接”，会立即撤销权限，从 `~/.claude.json` 中移除该项，删除备份和未修改过的技能。若通过命令连接，还需运行 `claude mcp remove --scope user incarnamind`。仅移除客户端设置不会撤销配对。

连接异常时，见[遇到问题时](agents.zh-CN.md#遇到问题时)。
