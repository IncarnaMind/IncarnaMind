# 快速上手

[English](quick-start.md) · **简体中文**

IncarnaMind 可直接配合你已在使用的 AI 程序工作，例如 Claude Code、Codex、Antigravity、OpenCode 等。无需注册 IncarnaMind 账号，也不必在应用内配置 API 密钥或模型。

## 1. 安装

从 [发布页](https://github.com/IncarnaMind/IncarnaMind/releases) 下载适合你电脑的安装包：

- **macOS（Apple 芯片）：** 打开 .dmg 文件，将 IncarnaMind 拖入“应用程序”。
- **Windows：** 运行 .exe 安装程序。
- **Linux：** 在 Ubuntu 或 Debian 上安装 .deb 安装包，或为 .AppImage 添加可执行权限后运行。

测试版尚未签名，第一次打开时 macOS 和 Windows 会拦下来。该点哪里，以及 Linux 提示沙盒未开启时怎么办，见 [常见问题排查](troubleshooting.zh-CN.md)。IncarnaMind 会自动检查更新（随时可在 `设置` › `隐私` 关闭），并在 `设置` › `通用` › `关于` 显示当前 `版本`。

## 2. 连接你的 AI

首次打开 IncarnaMind 时，先在 `你主要做哪些工作？` 选择你的工作场景，再点击 `发送并继续`、`不发送，继续` 或 `继续`（或点击 `跳过`）。下一步的 `你的 AI` 会列出这台电脑上找到的 AI 应用，并默认勾选第一个。确认勾选你在用的那个，点击 `连接`。之后它可以读取你的全部文档和笔记；你问的内容和它读取的内容会发给它所用的 AI 模型。连接后会打开一篇示例笔记，方便你马上试一试。

**这台电脑上还没有 AI 程序？** 下面两种办法都不用输入命令：

- **有 Claude 付费套餐**（Pro、Max、Team 或 Enterprise）：点击 Claude Code 旁的 `安装`。IncarnaMind 会运行 Anthropic 自己的安装程序，不需要管理员权限，随后浏览器会打开登录页。Claude 免费版不包含 Claude Code。
- **使用 ChatGPT：** 点击它旁边的 `获取应用`，安装桌面应用并在其中登录，再回到 IncarnaMind，勾选它并点击 `连接`。之后在 ChatGPT 自己的窗口里提问。

Anthropic 和 OpenAI 的服务并非在所有国家和地区都能使用。用不了时，可以在 `其他应用…` 里连接你能用的程序，例如 Qwen Code 或 Kimi Code。这两个程序需要用命令安装；WorkBuddy 是桌面应用。

**使用 API 密钥，或自己电脑上的模型：** 请用 [OpenCode](https://opencode.ai/docs/)，它在 `其他应用…` 里。它需要用命令安装，密钥或模型也在它里面设置。

也可以点击 `稍后设置`。没有 AI 时，你仍然可以添加、阅读和搜索文件，写笔记，录制会议。提问和核对需要 AI，准备好后点击 `连接你的 AI`。

想再连接别的 AI，或只让它读取部分文件夹，随时可以在 `设置` › `AI` 中修改。权限与范围说明见 [连接你的 AI](connect-your-ai.zh-CN.md)，各 AI 自己的设置步骤见 [连接智能体技术说明](agents.zh-CN.md)。

## 3. 添加文件

打开侧边栏的 `首页`，点击侧边栏顶部的 **+**（`新建或添加`），或在 `全部` 中点击 **+**：

- `添加文档…`：在原处读取并索引 PDF、Word、PowerPoint、Excel 和文本文件，只保存可搜索的文字，不复制文件本身（macOS：⌘O，Windows 和 Linux：Ctrl+O）。
- `关联文件夹…`：直接就地读取电脑上的文件夹，不会额外复制文件。

IncarnaMind 会在你的电脑上完成读取和索引，不会上传到任何 IncarnaMind 服务器。

## 4. 在笔记里提问

在 `首页` 点击 `新建笔记`（或从侧边栏顶部的 **+** 选择，或按 macOS：⌘T，Windows 和 Linux：Ctrl+T）。

在笔记底部的输入框（`提问，或描述要做的修改…`）中输入问题，或直接点选 `总结这些文档`，然后按回车键（或点击 **↑** 按钮，即 `发送`）。你的 AI 会读取你的文档并在这里回答；让它写进笔记，它就直接写进笔记。

## 5. 核对句子并打开原文

点击笔记顶部的 `核对`。

- 你的 AI 会拿每句话和你的文档对照，需要留意的句子旁会出现标记。
- IncarnaMind 会在你的电脑上逐字确认每段引文确实在对应的文档里。

点击句子旁的标记，可以看到原因和文档中的原话。点击卡片中的引文（或点击显示的 `打开该页`、`打开文档`），会在笔记旁打开原文并高亮这些文字。文档支持某句话时，点击 `添加为引用`，就会在句末加上编号引用。

## 接下来

- [连接你的 AI](connect-your-ai.zh-CN.md) — 支持的程序、文件夹范围、模型切换和断开方式。
- [核对的工作原理](how-the-check-works.zh-CN.md) — 每种核对结果和标记的含义。
- [你的数据去向](where-your-data-goes.zh-CN.md) — 哪些留在本地，哪些发给你的 AI。
- [快捷键](keyboard-shortcuts.zh-CN.md) — 应用内所有快捷键。
- [常见问题排查](troubleshooting.zh-CN.md) — 未签名提示、更新、会议权限、无法读取的文件和 AI 登录问题。
- [换到新电脑](new-computer.zh-CN.md)
