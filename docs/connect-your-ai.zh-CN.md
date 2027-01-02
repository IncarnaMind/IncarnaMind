# 连接你的 AI

[English](connect-your-ai.md) · **简体中文**

IncarnaMind 可以直接连接你电脑上已有的 AI 程序，让你在笔记里针对文档提问，或在你自己的 AI 窗口中调用 IncarnaMind。无需注册 IncarnaMind 账号，也不必配置 API 密钥。

## 直接在笔记中提问

打开 `设置` › `AI`（首次使用时为 `你的 AI`）。在 `本机已安装` 下打开已安装命令行程序的开关即可（支持 Claude Code、Codex、OpenCode、Antigravity、Gemini CLI、Qwen Code、Kimi Code 和 Goose），不写入配置文件。新安装后点击 `刷新`，或打开 `连接其他 AI…` 后通过 `其他程序…` 添加其他兼容命令行程序。

## 也在 AI 自己的窗口中使用 IncarnaMind

- **`本机已安装` 中的命令行程序：** 打开开关后，展开 `也在 Claude Code 中直接使用 IncarnaMind`（显示对应程序名），点击 `在 Claude Code 中配置…` → `允许并连接`。
- **桌面和 IDE 应用**（桌面应用显示为 ChatGPT，以及 Claude、Cursor、VS Code、Cline、WorkBuddy，或未检测到的程序）：点击 `连接` → `允许并连接`（未检测到该应用时显示 `仍然连接`）。

Claude Code（~/.claude.json，断开前保留备份）、ChatGPT 和 Codex（~/.codex/config.toml）、VS Code（~/.copilot/mcp-config.json）、Antigravity（~/.gemini/config/mcp_config.json）、Cline（~/.cline/data/settings/cline_mcp_settings.json）、Kimi Code（~/.kimi-code/mcp.json）和 WorkBuddy（~/.workbuddy/mcp.json）会在预览后写入配置并保留其余内容，支持技能的还会安装简短的 incarnamind 技能文件。Claude（桌面版）和 Cursor 会打开各自的安装提示，点击**安装**即可。

其他程序（包括 OpenClaw、Devin Desktop、Kilo Code、Zed、Trae、Qoder、CodeBuddy、MiniMax Code，以及从终端自行接入的 OpenCode、Gemini CLI、Qwen Code、Goose）通过复制命令或粘贴配置完成连接。[哪些程序能核对文件](agents.zh-CN.md#checking-files)、路径、命令和工具见 [连接智能体技术说明](agents.zh-CN.md)。

在公司代理后面时，IncarnaMind 启动的程序会使用你电脑上设置的代理；如果你自己给它设过代理，就用你设的。暂不支持要求程序输入用户名和密码的代理，也不支持只有 SOCKS 的代理。如果公司有自己的 AI 地址，而且只写在程序的配置文件里，请在终端的环境变量 NO_PROXY 中加上这个地址，它就不会经过代理。

## “已连接”允许哪些操作

连接时由你决定它能读取的范围：

- `我的全部文档和笔记，包括以后添加的`：随资料库变化自动生效，但永远不包含开启了 `只在本文件夹内工作` 的文件夹，也不包含应用自带示例（除非你在示例中主动向它提问）。
- `选择文件夹`：只允许访问你勾选的文件夹及其子文件夹。外部应用连接的范围随时可在 `文件夹…` 中修改。

在允许的范围内，已连接的 AI 可以列出和搜索文档，读取段落、笔记和会议转写稿，核对引文，并让 IncarnaMind 在你的电脑上对表格数据做计算。如果你允许它写入，它还可以新建笔记和页面，也可以修改你的笔记，每次修改都能撤销。在笔记的对话里，对其他笔记的修改要等你确认；对 PowerPoint 演示文稿的修改始终要等你确认。

在笔记里调用命令行程序时，它会按自身配置和工具在你的电脑上运行；它要先问你的，会显示为一张卡片；设为自主执行时，它不会先问。

## 在笔记中选择 AI 和模型

在笔记底部的输入框（`提问，或描述要做的修改…`）旁，点击程序选择器可切换当前笔记使用的 AI，点击旁边的 `模型` 可选择该程序提供的模型。每篇笔记会记住自己的选择，新建笔记默认沿用你上次使用的程序。

## 哪些内容会被发送、发给谁

你输入的问题，以及 AI 读取的段落、笔记或转写稿，会从你的电脑发给对应的 AI 程序及其所使用的 AI 模型，遵循该服务的订阅条款与隐私政策，中间不经过任何 IncarnaMind 服务器。

在 `设置` › `AI` 中开启 `所有内容都留在这台电脑上`，会立即暂停所有已连接的 AI，包括使用本机模型的 AI。每项功能具体发送哪些字段，见 [你的数据去向](where-your-data-goes.zh-CN.md)。

## 撤销或断开连接

刚连接好由 IncarnaMind 写入配置的程序时，可立即点击 `撤销` 恢复原配置文件并移除技能文件。之后随时可在 `设置` › `AI` 中停止使用：

- 在 `本机已安装` 中关闭开关，即可停止在笔记中使用该程序。
- 点击外部应用连接旁的 `断开连接`（或 `全部断开…`），会立即吊销密钥、关闭现有连接，并移除 IncarnaMind 写入的配置条目和未修改过的技能文件（在其他应用中自行添加的条目请在对应应用中移除）。

每个外部应用连接旁还提供 `活动`（查看读写记录）和 `修复`（重新写入损坏的配置）。

## 相关页面

- [快速上手](quick-start.zh-CN.md)
- [连接智能体技术说明](agents.zh-CN.md)
- [你的数据去向](where-your-data-goes.zh-CN.md)
- [常见问题排查](troubleshooting.zh-CN.md)
