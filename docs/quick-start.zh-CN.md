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

首次打开 IncarnaMind 时，`你的 AI` 会列出这台电脑上已安装的 AI 程序。

1. 点击对应程序旁的 `连接`。
2. 选择它可读取的范围：`我的全部文档和笔记，包括以后添加的`，或 `选择文件夹`。
3. 点击 `允许并连接`。

之后随时可在 `设置` › `AI` 的 `本机已安装` 中连接或切换程序。完整支持列表和权限说明见 [连接你的 AI](connect-your-ai.zh-CN.md)。

## 3. 添加文件

点击侧边栏顶部的 `新建或添加`：

- `添加文档…`：将 PDF、Word、PowerPoint、Excel 和文本文件加入资料库。
- `关联文件夹…`：直接就地读取电脑上的文件夹，不会额外复制文件。

IncarnaMind 会在你的电脑上完成读取和索引，不会上传到任何 IncarnaMind 服务器。

## 4. 在笔记里提问

点击 `新建笔记`（macOS：⌘T，Windows 和 Linux：Ctrl+T）。

在笔记底部的输入框（`提问，或描述要做的修改…`）中输入问题，或直接点选 `总结这些文档`，然后点击 `发送`。你的 AI 会读取已共享的文档并将内容写入笔记，每处来源都带有编号引用。

## 5. 核对句子并打开原文

点击笔记顶部的 `核对`。

- IncarnaMind 会在你的电脑上逐字核对每条引用的引文。
- 你的 AI 会对照文档逐句核对说法，并标出需要留意的地方。

点击笔记中的任意引用或标记即可查看核对结果，再点击 `打开该页`（或 `打开文档`），即可在笔记旁打开原文并高亮对应段落。

## 接下来

- [连接你的 AI](connect-your-ai.zh-CN.md) — 支持的程序、文件夹范围、模型切换和断开方式。
- [核对的工作原理](how-the-check-works.zh-CN.md) — 每种核对结果和标记的含义。
- [你的数据去向](where-your-data-goes.zh-CN.md) — 哪些留在本地，哪些发给你的 AI。
- [快捷键](keyboard-shortcuts.zh-CN.md) — 应用内所有快捷键。
- [常见问题排查](troubleshooting.zh-CN.md) — 未签名提示、会议权限、无法读取的文件和 AI 登录问题。
