# 快速上手

[English](quick-start.md) · **简体中文**

IncarnaMind 可直接配合你已在使用的 AI 程序工作，例如 Claude Code、Codex、Antigravity、OpenCode 等。无需注册 IncarnaMind 账号，也不必在应用内配置 API 密钥或模型。

## 1. 安装

从 [发布页](https://github.com/IncarnaMind/IncarnaMind/releases) 下载适合你电脑的安装包：

- **macOS（Apple 芯片）：** 打开 .dmg 文件，将 IncarnaMind 拖入“应用程序”。
- **Windows：** 运行 .exe 安装程序。
- **Linux：** 在 Ubuntu 或 Debian 上安装 .deb 安装包，或为 .AppImage 添加可执行权限后运行。

如果 macOS 或 Windows 提示测试版尚未签名，或 Linux 提示沙盒未开启，见 [常见问题排查](troubleshooting.zh-CN.md)。

## 2. 连接你的 AI

首次打开 IncarnaMind 时，先在 `你主要做哪些工作？` 选择你的工作场景并点击 `继续`（或点击 `跳过`）。下一步的 `你的 AI` 会列出这台电脑上找到的 AI 应用，并默认勾选第一个。确认勾选你在用的那个，点击 `连接`。之后它可以读取你的全部文档和笔记；你问的内容和它读取的内容会发给它所用的 AI 模型。连接后会打开一篇示例笔记，方便你马上试一试。

想再连接别的 AI，或只让它读取部分文件夹，随时可以在 `设置` › `AI` 中修改。权限与范围说明见 [连接你的 AI](connect-your-ai.zh-CN.md)，各 AI 自己的设置步骤见 [连接智能体技术说明](agents.zh-CN.md)。

## 3. 添加文件

打开侧边栏的 `首页`（或在 `全部` 中点击 **+**）：

- `添加文档…`：在原处读取并索引 PDF、Word、PowerPoint、Excel 和文本文件，不会复制原文件。也可以从侧边栏顶部的 **+**（`新建或添加`）中选择，或按 ⌘O（Windows 和 Linux：Ctrl+O）。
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
- [常见问题排查](troubleshooting.zh-CN.md) — 未签名提示、会议权限、无法读取的文件和 AI 登录问题。
