<!-- README.md 与 README.zh-CN.md 逐节对应，修改时请两份一起改。 -->

<p align="center"><a href="README.md">English</a> · <b>简体中文</b></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="build/icon/svg/mac-dark.svg">
    <img src="build/icon/svg/mac-light.svg" width="96" height="96" alt="">
  </picture>
</p>

<h1 align="center">IncarnaMind</h1>

<p align="center"><b>给任何 AI 用的文档层：它写，这里对着你的文件核对。</b></p>

<p align="center">免费开源的桌面应用，支持 macOS、Windows 和 Linux。<br>你自己的 AI 在这里生成笔记、页面、演示文稿、工作簿和 Word 文件。它们和你的文档、会议集中在一处。<br>逐句逐数对照原文核对，并保留之前的版本。</p>

<p align="center">不用注册 IncarnaMind 账号。连接 Claude Code 或<a href="docs/agents.zh-CN.md">你已经在用的其他 AI</a>。</p>

<p align="center"><a href="https://github.com/IncarnaMind/IncarnaMind/releases"><img src="docs/images/download-zh.svg" width="131" height="40" alt="下载测试版"></a>&nbsp;&nbsp;<a href="https://tally.so/r/LZA5aG?ref=readme-zh"><img src="docs/images/notify-zh.svg" width="187" height="40" alt="alpha 上线时通知我"></a></p>

<p align="center">
  <a href="#下载">macOS、Windows、Linux</a> ·
  <a href="#核对是怎么做的">核对是怎么做的</a> ·
  <a href="#隐私">隐私</a> ·
  <a href="https://github.com/IncarnaMind/IncarnaMind/discussions">讨论区</a>
  <br><br>
  <img alt="桌面应用，支持 macOS、Windows 和 Linux" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-desktop%20app-17191C">
  <a href="https://github.com/IncarnaMind/IncarnaMind/releases"><img alt="最新预发布版" src="https://img.shields.io/github/v/release/IncarnaMind/IncarnaMind?include_prereleases&label=pre-release&color=17191C"></a>
  <a href="LICENSE"><img alt="许可证：Apache-2.0" src="https://img.shields.io/github/license/IncarnaMind/IncarnaMind?color=17191C"></a>
  <a href="https://github.com/IncarnaMind/IncarnaMind/stargazers"><img alt="GitHub 星标" src="https://img.shields.io/github/stars/IncarnaMind/IncarnaMind?color=17191C"></a>
</p>

<p align="center"><img src="docs/images/demo-agent-zh-CN.gif" width="880" alt="请 Claude Code 写一份 Northwind Retail 的信贷备忘录，并配一张杠杆率对照契约上限的图表。它根据文件把备忘录写进 IncarnaMind，再逐句核对。笔记打开后有表格和图表，其中一句标为“部分有依据”。在这句的卡片上点“交给 Claude Code”，Claude Code 按文件原文改写，标记随之消失。接着录制一段通话，在这台电脑上转写。停止后点“用 Claude Code 整理会议笔记”，Claude Code 给出会议笔记，每一条都引用转写稿原话。"></p>

<p align="center"><sub>应用里的两次真实操作，用的是测试文档和一段合成人声的测试通话：Claude Code 使用 Claude Haiku 5.5 撰写、核对并修改这份备忘录，并整理会议笔记，IncarnaMind 里没有设置 AI 模型。通话在这台电脑上转写。等待的部分已剪掉，Claude Code 一栏按运行记录重绘。<a href="https://github.com/IncarnaMind/IncarnaMind/releases/download/v0.1.0-alpha.6/IncarnaMind-film-2026-11-21-zh-CN.mp4">下载 46 秒的高清影片</a>（MP4，4 MB）。<br>Alpha 阶段：免费测试版，暂未签名。公开 alpha 将在 2027 年初开放。</sub></p>

## 下载

| 系统 | [Releases 页面](https://github.com/IncarnaMind/IncarnaMind/releases)上的文件 |
|---|---|
| macOS，Apple 芯片（M1 及更新机型） | `.dmg` |
| Windows | `.exe` |
| Linux | Ubuntu 和 Debian 用 `.deb`，或 `.AppImage` |

不支持 Intel 处理器的 Mac。测试版更新频繁，暂未签名，第一次打开时系统会提示风险。Windows 版将通过 SignPath Foundation 签名（[代码签名政策](docs/code-signing-policy.md)）。

第一次使用 IncarnaMind？可以先看[快速上手](docs/quick-start.zh-CN.md)、[连接你的 AI](docs/connect-your-ai.zh-CN.md)、[快捷键](docs/keyboard-shortcuts.zh-CN.md)、[换到新电脑](docs/new-computer.zh-CN.md)、[常见问题排查](docs/troubleshooting.zh-CN.md)和[出现问题时](docs/when-something-goes-wrong.zh-CN.md)。

<details>
<summary>系统不让打开时</summary>

- **Edge** 提示“很少有人下载”：点击文件旁的 **…**，选择**保留**，再点击**删除**上的箭头，选择**仍然保留**。
- **Windows** 提示“Windows 已保护你的电脑”：点击**更多信息**，再点击**仍要运行**。
- **macOS** 提示无法验证 IncarnaMind：先打开一次并点击**完成**，不要点**移到废纸篓**。然后前往**系统设置 › 隐私与安全性**，向下找到**仍要打开**并点击，在接着出现的提示里再点一次**仍要打开**，最后输入这台 Mac 的密码。完成签名和公证之前（或直接从 .dmg 打开、未拖入“应用程序”时），应用无法自动更新，有新版本时会提示下载。
- **Linux**：AppImage 需要先运行 `chmod +x IncarnaMind-*.AppImage`。Ubuntu 22.04 及以上还要运行 `sudo apt install libfuse2`（24.04 及以上是 `libfuse2t64`）。在 24.04 及以上，AppImage 不启用应用的沙盒。.deb 安装包和放在只读文件夹里的 AppImage 无法自动更新，有新版本时会提示下载。

</details>

<details>
<summary>从源代码运行</summary>

需要 Node.js 24 或更新版本：

```shell
git clone https://github.com/IncarnaMind/IncarnaMind.git && cd IncarnaMind
npm install && npm run dev
```

</details>

## 它能做什么

| | |
|---|---|
| **你的 AI 在这里生成** | 把你的全部文档，或你选的文件夹，交给 [Claude Code](docs/claude-code.md#简体中文)、[Codex](docs/codex.md#简体中文)、OpenCode、Antigravity 或[你已经在用的其他 AI](docs/agents.zh-CN.md)。它生成的笔记、页面、演示文稿、工作簿和 Word 文件都会落在这里。一篇笔记就是为一个主题准备的笔记本。你让 AI 做的修改会直接写入笔记，⌘Z 就能撤销。 |
| **全部集中在一张列表** | 你电脑上的文件（PDF、Word、PowerPoint、Excel 等，在原处直接读取）、AI 生成的内容和会议都在**全部**里，随时搜索，也能按你添加的、AI 生成的、会议、文件夹或格式筛选。 |
| **点开就是标签页** | 无论是笔记、页面、演示文稿、工作簿、Word 文件、PDF 还是会议，点一下就在你文件旁的标签页打开，随时阅读、用 ⌘F 查找或核对；笔记和演示文稿还能直接在标签页里编辑。 |
| **一键核对每一种内容** | 笔记、页面、演示文稿、工作簿、Word 文件、PDF、保存的网页和 AI 回复，用同一个“核对”按钮对照你的文件逐句逐数检查。只标出需要留意的地方并附上原文页，结果跟着当前内容和版本保留。在笔记里，点一下就能把句子交回给你的 AI 修改。[哪些 AI 程序能核对文件](docs/agents.zh-CN.md#checking-files)。 |
| **统一的版本列表** | 每项内容的标题旁都有一个版本列表，记着谁改的、什么时候改的，文字类内容还能逐词对比。需要时一步恢复之前的版本，⌘Z 可以撤销；演示文稿以外的外部文件保留只读的旧版本记录。你自己的演示文稿保留最初的一份和最近的几份，最多 10 份。 |
| **会议** | 在你的电脑上录制通话并实时转写，会后笔记的每一条都引用发言人原话。你的 AI 也能和文件一起读取、引用会议。 |
| **Word 进出** | 把 Word 文件导入为笔记，改完再导出为 Word：没动过的部分原样保留，你的修改可写成修订。也可以导出核对完的 Word 文件，只把需要留意的句子加为 Word 批注，或把笔记导出为带脚注的 Word。 |

## 核对是怎么做的

每一句话都对照你文件里能下结论的段落核对。站得住的句子不加任何标记；需要看一眼的会被标出，写明原因，点一下就打开原文那一页。

数字按数值比较。从原文四舍五入来的算通过，不一样的会被标出。整张表的合计、平均或计数，会在你的电脑上用代码重新算一遍，卡片上给出算的过程。

结论所依据的每一段引文，都由代码确认确实在那一页。“找到引文”只说明这段文字在那里，能不能证明你的句子，要你自己看。核对只拿写出来的内容和你的文件比，文件本身有错，它发现不了。[完整规则](docs/how-the-check-works.zh-CN.md)。

## 和同类产品比较

| | IncarnaMind | Gemini Notebook¹ | Open Notebook | AnythingLLM |
|---|:-:|:-:|:-:|:-:|
| 开源 | ✓ | ✗ | ✓ | ◐ |
| 桌面应用，不需要账号 | ✓ | ✗ | ◐ | ✓ |
| 在原处读取本地文件夹 | ✓ | ✗ | ✗ | ◐ |
| 核对你的 AI 智能体写的内容 | ✓ | ✗ | ✗ | ✗ |
| 用你自己的 AI 订阅或密钥 | ✓ | ✗ | ◐ | ◐ |
| 点开引用到原文那一页，引文高亮 | ✓ | ◐ | ✗ | ✗ |
| 核对你自己写的草稿 | ✓ | ✗ | ✗ | ✗ |
| 编辑 Word 文件，没改的部分原样保留 | ✓ | ✗ | ✗ | ✗ |
| 表格数据分析 | ✓ | ✓ | ✗ | ◐ |
| 会议 | ✓ | ✗ | ✗ | ✓ |

<sub>✓ 支持 · ◐ 部分支持或未说明 · ✗ 官方文档中没有。¹ 原名 NotebookLM。依据各产品 2026 年 10 月和 11 月的官方文档：[Gemini Notebook](https://support.google.com/gemininotebook/)、[Open Notebook](https://github.com/lfnovo/open-notebook)、[AnythingLLM](https://docs.anythingllm.com/)。</sub>

## 隐私

不需要账号。IncarnaMind 在原处读取你的文件，只有你亲手编辑演示文稿，或确认你的 AI 对它提出的修改时，才会改动你的文件，并会先保留原样，方便你恢复。你问的内容，以及你的 AI 为回答而读取的内容，会发给它所用的 AI 模型。

| 内容 | 去向 |
|---|---|
| 你的文件、笔记和搜索索引 | 你的电脑 |
| 写作和核对 | 你的 AI，以及它所用的 AI 模型。IncarnaMind 向它提供你的全部文档和笔记，或只提供你选的文件夹（及笔记的搜索范围）；它自己的工具不受此限制。后台核对发送待核对的句子、其上下文和匹配的段落 |
| 你连接的智能体从 IncarnaMind 读取的内容 | 该智能体自己的 AI 模型，按该服务的条款处理。IncarnaMind 向它提供你的全部文档和笔记，或只提供你选的文件夹；开启**所有内容都留在这台电脑上**后暂停。智能体自己的其他工具仍由它自己控制 |
| 笔记对话里你自己的 AI（Claude Code、Codex、OpenCode、Antigravity 等） | IncarnaMind 会把该对话可读取的文档和笔记整理成纯文本副本，放在对话的文件夹里（移出范围后几秒内清除，应用运行时闲置一小时后清理）。你的 AI 还可以按它自己的设置，用它自己的工具（命令、文件、网页）在这台电脑上操作。IncarnaMind 显示每一步，并把它要问你的、连同可以明确说明范围的回答转给你；长期有效的回答会保存在那个程序自己的设置里。你的 AI 用这些工具做的事，IncarnaMind 看不到，也无法撤销 |
| 会议录音 | 在你的电脑上转写，除非你选择云端服务 |
| 可选云端服务（云端转写、云端搜索、重新排序、核查参考文献、查找论文、日历、安装 Claude Code） | 你同意后才会发送 |
| 使用数据和崩溃报告 | 测试版默认发送使用数据，可随时关闭；正式版默认关闭。崩溃报告你打开才会发送。两者都绝不包括你的文件 |
| API 密钥 | 系统自带的安全存储。Linux 没有密钥环时，你可以选择实际上等同于明文的存储方式 |

你的 AI 所用的服务会保存什么，取决于你在那个服务里的套餐和设置，IncarnaMind 管不了。只有旧版本里设置过的模型，IncarnaMind 才会在服务支持时要求它不保存你的请求。每一项发送什么、怎么关闭，见 [docs/privacy.md](docs/privacy.md) 和**设置 → 隐私**。处理客户文件，请看[客户数据声明](docs/client-data-statement.zh-CN.md)。

<details>
<summary><b>常见问题</b></summary>

- **要花钱吗？** 不用，开源免费（Apache 2.0 许可证）。模型的费用由提供它的服务收取，或者由你已有的订阅承担。
- **和 NotebookLM（现名 Gemini Notebook）有什么不同？** 它在你的电脑上运行，文件在原处读取，不需要账号。能用你已经在用的 AI，既核对它写的内容，也核对你自己写的草稿；点开引用就到原文那一页，还能导出带脚注的 Word。其余见上面的比较表。
- **核对会漏掉什么吗？** 会：可能漏掉义务的变化，比如把“可以”写成“应当”。
- **能用哪些 AI？** 可以连接你已经在用的智能体，比如 [Claude Code](docs/claude-code.md#简体中文)、[Codex](docs/codex.md#简体中文)、OpenCode 或 Antigravity，其他的见 [docs/agents.zh-CN.md](docs/agents.zh-CN.md)。
- **能离线用吗？** 模型下载好之后，读取文件、搜索和本机转写都可以离线。提问和核对需要你的 AI。
- **能用在客户文件上吗？** 你的文件留在你的电脑上，只有你连接的 AI 和你允许的服务会收到内容。请先看[客户数据声明](docs/client-data-statement.zh-CN.md)。
- **会改动我的文件吗？** 只有你亲手编辑演示文稿，或确认你的 AI 对它提出的修改时才会；写入前会先保留文件原样，你可以恢复。你在笔记里请来的 AI 还有它自己的工具，按你给那个 AI 的设置运行。其余内容只写入它自己的数据文件夹和你导出的文件。
- **怎么备份？** 复制数据文件夹就行，里面有你的笔记、搜索索引和设置。Claude Code、Codex 和 OpenCode 处理笔记请求时，以及后台核对时，发送和读取内容的记录也保存在这里。这份记录在 14 天没有更新后删除。你自己的 AI 在笔记对话中处理的文件在它旁边的一个文件夹里，名称以“IncarnaMind Own AI conversations”开头。

</details>

## 参与贡献

欢迎贡献代码、用你自己的文档测试、翻译和提建议。请先看 [CONTRIBUTING.md](CONTRIBUTING.md)，或者[提一个 issue](https://github.com/IncarnaMind/IncarnaMind/issues/new/choose)，或在[讨论区](https://github.com/IncarnaMind/IncarnaMind/discussions)提问。

## 项目由来

IncarnaMind 始于 2023 年，最初是一个和 PDF 对话的 Python 工具，收获了约 800 个星标。2026 年，它围绕一个想法重写成桌面应用：基于你的文件给出的回答，只有能核对才有用。旧工具保留在 [`v1-python-cli`](https://github.com/IncarnaMind/IncarnaMind/tree/v1-python-cli) 标签下。如果 IncarnaMind 对你有帮助，点个星标能让更多人找到它。

<details>
<summary>引用 IncarnaMind</summary>

```bibtex
@misc{IncarnaMind2023, author = {Junru Xiong}, title = {IncarnaMind}, year = {2023},
  publisher = {GitHub}, journal = {GitHub Repository},
  howpublished = {\url{https://github.com/IncarnaMind/IncarnaMind}}}
```

</details>

## 许可证

[Apache License 2.0](LICENSE)。随应用附带的字体（Source Serif 4、JetBrains Mono、Carlito、Caladea，以及数据分析图表中文所用的 Noto Sans SC）采用 [SIL Open Font License 1.1](https://openfontlicense.org)。引用格式和语言文件原样取自 [Citation Style Language](https://citationstyles.org/) 项目，采用 [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) 许可，由 [Hayagriva](https://github.com/typst/hayagriva)（MIT 或 Apache-2.0）排版。相关声明见 [`resources/notices`](resources/notices)。
