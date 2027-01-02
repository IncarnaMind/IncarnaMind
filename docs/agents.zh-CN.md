# 把你的 AI 智能体连接到 IncarnaMind

[English](agents.md)

从公开 alpha 版本开始提供；连接默认关闭，需要你开启并批准每个配对。

如果你在用 Claude、ChatGPT、Codex、Cursor、VS Code、OpenCode 或 Antigravity 这类 AI 智能体，可以让它搜索你在 IncarnaMind 中的文档和笔记（全部，或你选择的文件夹）并引用其中内容。它从 IncarnaMind 得到的每条引文都会与你的文档核对，你也可以在 IncarnaMind 中打开任意一条，查看它在文档中的位置。

附有具体命令和设置的指南（含中英文）：[Claude Code](claude-code.md)、[Codex](codex.md)、[Cursor](cursor.md)。简明入门见[快速上手](quick-start.zh-CN.md)、[连接你的 AI](connect-your-ai.zh-CN.md)和[常见问题排查](troubleshooting.zh-CN.md)。

## 开始之前

1. 打开 IncarnaMind，进入“设置 → AI”，最上面是“你的 AI”。
   - 在笔记里提问（已检测到的命令行程序）：在“本机已安装”下打开对应程序的开关即可（Claude Code、Codex、OpenCode、Antigravity、Gemini CLI、Qwen Code、Kimi Code 或 Goose），不写入配置文件。
   - 也在该程序自身中使用 IncarnaMind：打开开关后，展开“也在 Claude Code 中直接使用 IncarnaMind”（显示对应程序名），点击“在 Claude Code 中配置…”。
   - 桌面和 IDE 应用（桌面应用显示为 ChatGPT，以及 Claude、Cursor、VS Code、Cline、WorkBuddy，或未在“本机已安装”中列出的程序）：点击“连接”（列表收起时，先点“连接 AI…”或“连接其他 AI…”；输入名称可查找其他智能体）。
2. 选择它可以读取的内容，然后点击“允许并连接”（未在这台电脑上检测到该应用时显示“仍然连接”）。默认已选“我的全部文档和笔记，包括以后添加的”：智能体可以读取每个文件夹，以及不在文件夹中的内容（包括你在那里的笔记），都以每次调用时为准，所以你之后添加的文件夹、文档或笔记也会共享。只在本文件夹内工作的文件夹从不在其中：它只能在“选择文件夹”中单独共享，你有这样的文件夹时，对话框会说明。你关联的文件夹和其他文件夹一样，默认在其中，除非你让它只在本文件夹内工作。应用自带的示例不共享：你在某个示例里向智能体提问，或在那里用它核对后，它才会读取那个示例的笔记和示例自带的文档，详见[隐私说明](privacy.md)。还没有文件夹时，没有别的可选，对话框会直接说明。

   选“选择文件夹”时，改为勾选文件夹。所选的文件夹也会共享其中的文件夹，连同其中的文档、笔记和会议：列表中它们会随之勾选，取消勾选后它们恢复各自的选择。只在本文件夹内工作的文件夹只能单独共享，它里面的内容不会随外面的文件夹一起共享。其他内容它都无法读取；不选文件夹就什么都读不到。“不在文件夹中”也可以选：它指每次调用时不在任何文件夹中的文档，所以之后添加的文档会共享，放进文件夹的文档就不再共享。笔记随它所在的文件夹共享，会议随它的笔记共享：转写稿跟着笔记走。允许写入并选了“不在文件夹中”的智能体，会把笔记和页面写在那里，也能读取它自己写的这些笔记和页面，但读不到你其他不在文件夹中的笔记，也读不到其中的会议。选了全部时，它没有指明自己的文件夹就把笔记写在不在文件夹中的位置，不在文件夹中的页面仍只有它自己能读取。

   之后可以在“设置 → AI”中该连接旁的“文件夹…”里修改，选项相同。从全部改为“选择文件夹”时，会先勾选当时全部所包含的文件夹，所以只有之后添加的内容不再共享。有这个选项之前建立的连接保留原来的文件夹：在你选择全部之前，共享范围不会扩大。
3. 按下面对应智能体的一步操作完成连接。

使用智能体时请保持 IncarnaMind 打开：智能体需要与它通信。

**它能读取什么。** 它可读取的文件夹及其中文件夹的文档列表（每个文档的名称和类型，不含内容）、这些文档的内容（按段落给出：一篇文档不超过约 8,000 个 token 时一次读完，更长的分几部分读取）、核对过的引文、这些文件夹中的笔记及其中每场会议的转写稿（发言人名字以转写稿中的为准，还有会议开始的时间）、这些文件夹中的页面，以及选了“不在文件夹中”时它自己写在那里的笔记和页面。它也可以请 IncarnaMind 在这台电脑上推算数字（用代码处理这些文件夹中的表格或 CSV 文件，或处理它可读取内容的名称、类型和文件夹，后者只返回数字）；在你允许它写入时，还可以核对它自己写的笔记。通过 IncarnaMind，它不能获取文档的原始文件，不能读取其他文件夹，也不能自行改动你的文件。你允许它写入时，它可以新建笔记和页面，也可以修改你的笔记：每次修改立即生效，可以撤销；会改写你自己一半以上文字的修改要等你确认。对演示文稿的修改始终要等你确认，之后也可以在版本列表里恢复。页面由智能体写成，比如带图片的报告或小型仪表盘，自带样式和脚本：IncarnaMind 在单独的标签页中显示它，其中的引用可以打开对应的段落，它发布的每个版本都会保留。你不能编辑页面；删除页面和删除笔记一样。页面用到的图片等文件，以及它写的笔记中的图片文件，IncarnaMind 只复制智能体指明的那些。需要更多内容时，它会分次请求。引文匹配只表示原文中有这些文字，不代表它支持智能体的判断。

**它没找到时。** 你有未共享给智能体的文件夹、文档或笔记时，它的搜索结果、它可读取内容的列表，以及它读不到某项内容时的拒绝说明，都会多一句话说明这一点，并说你可以在“设置 → AI”中共享更多，这样它能告诉你，而不是说什么都没有。这句话不说出任何名称或数量：无论漏掉一项还是一千项都一样，没有未共享的内容时就没有这句话。只在本文件夹内工作的文件夹未共享时算在内；示例、回收站中的内容和智能体提交的文件不算。

**哪些内容会离开你的电脑。** 智能体读到的内容会发送给它所用的 AI 模型，适用该服务的条款，而非 IncarnaMind 的条款。某些套餐可能会用这些内容训练模型，请查看你的智能体的隐私设置。开启“所有内容都留在这台电脑上”（在“设置 → AI”中）时，所有智能体都会暂停。页面不联网：它不从互联网或这台电脑加载任何内容，也不保存任何内容；它链接的网站只有在你点击“在浏览器中打开”时才会在浏览器中打开。智能体的其他工具和权限仍由它自己管理。

**停止使用。** 在“设置 → AI”中点击“断开连接”。它会立即撤销该智能体的密钥并关闭已有连接，此后它将无法读取任何内容。每个智能体的“活动”会列出它做过的每一件事。断开连接的智能体的活动，以及你为它发出的请求，会在 30 天后从数据库中彻底删除。

## 在智能体中提问

连接后，可以这样问你的智能体：

> 用 IncarnaMind 查一下，我的文档中如何规定取消期限？请给出引用并核对。

回复中会写明来源文档，有页码、章节等位置时也会标出。可以这样打开原文。

> 在 IncarnaMind 中打开这条引用。

也可以从 IncarnaMind 发起。在需要留意的句子的卡片上，或在笔记的核对中一次处理所有这些句子，点击“交给”加你的智能体名称（卡片上是“交给 Claude Code 修改”），智能体会打开并填好一行你自己的话，例如“把 IncarnaMind 在笔记‘信贷备忘录’里标出来的那句改好。”；智能体没有这种链接时，这行字会复制下来，由你粘贴。在那里点击发送。其余内容留在 IncarnaMind 中等这个智能体读取：哪篇笔记、每一句和它的核对结论，以及要改什么、什么不要动。你的智能体用 `read_request` 读取，只能读取一次，而且只在它能读取这篇笔记时；读取后卡片上会显示，它的“活动”里也能看到读到的内容。笔记上的“核对”也可以交给你的智能体：它用 `check_mind_yourself` 和 `report_check` 核对这篇笔记。智能体核对时如果为需要留意的句子给出了修改，并说明了哪些引文说法不同，句子的卡片会按“说法不同”“说法一致”分组列出引文，把修改画成笔记里待处理修订的样子，并给出“接受修改”（⌘↩）和“保留原句”。接受修改会绕开句中的引用和算出的数字，它们留在原处，可以一步撤销；会删掉引用或数字的修改不会提供，卡片会改为请智能体修改。这句话会显示“需重新核对”，直到智能体再次核对。智能体查看请求时若没有等待读取的，会得到说明，而不是报错。请求涉及的内容如果智能体已无权读取，请求会被拒绝并继续等待。

**它做出来的内容会打开。** 智能体写的笔记、它提交的文件所在的笔记，以及它发布的页面，会在 IncarnaMind 中打开一个标签页：你正在 IncarnaMind 里操作时，它排在当前标签页的后面；你在别的应用里时，它排在最前面，回来就能看到。如果这是你在 IncarnaMind 中向它提出的请求，并且它在这次连接里读取了请求，内容就会在前面打开，IncarnaMind 也会回到最前面；你自己单独使用的智能体，不会自己把 IncarnaMind 带到最前面。之后想再找到它，请智能体再次打开：它会像打开引文那样，在 IncarnaMind 中把这个笔记、文件或页面显示在最前面。

**导出页面。** 任何页面（包括正在查看的旧版本）都可以通过标签页栏的导出按钮、菜单或 ⌘K 中的**导出…**，或按 ⌘⇧E 保存到你的保存位置。**网页**会保存为单个独立的 `.html` 文件，内嵌图片、样式、脚本与字体，将引用链接到页尾的“来源”列表，保留同样的不联网策略，且不含你在页面里填写的内容；**PDF** 按页面当前显示的内容打印（包含背景、打印样式与已填写内容）；**图片**以 2 倍清晰度保存整页 `.png`（超长页面截断至 16,384 px），同样包含已填写内容。

<a id="checking-files"></a>
## 哪些程序能核对文件

凡是能在笔记里提问的程序，都能核对那篇笔记。Claude Code、ChatGPT（含 Codex）、OpenCode 和 Qwen Code（经验证的 0.29.1 版本）还能直接核对文件。

只连接了其他程序（例如 Antigravity、Gemini CLI、Kimi Code 或 Goose）时，在 Word 文件上点击“核对”，再点击“作为笔记核对”。文件的内容会放进同一文件夹里的一篇新笔记，在那里核对，原文件不变。PDF、演示文稿和工作簿需要用这四个程序之一核对。如果核对由早先版本的 IncarnaMind 中设置的 AI 模型完成，它也能核对文件。

## 各智能体的设置步骤

各应用不同版本的菜单名称可能略有差异。

<a id="claude-desktop"></a>
### Claude（桌面应用）

点击“连接”。Claude 会打开并显示 IncarnaMind：点击“安装”，然后新建一个对话。所有 Claude 套餐都可用，包括免费版。

在这个应用里，除非你点名 IncarnaMind，Claude 会把做好的东西放进它自己的文档和页面。所以请说清楚放在哪里。例如，“在 IncarnaMind 里写一篇三季度供应商报告。”会生成笔记，“在 IncarnaMind 里给我们的面包店做一个网页。”会生成页面。只说根据 IncarnaMind 文库来写，说明的是从哪里读，不是放在哪里。想让它自动这样做，在“设置 → AI”中点击该连接旁的“复制这句话”，粘贴到 Claude 的 Settings → Your Claude → Instructions 里。

Claude 安装用的文件会一直保留到 Claude 连接成功，不必着急，退出 IncarnaMind 也不会丢失。如果 Claude 提示找不到文件，在“设置 → AI”中点击该连接旁的“在 Claude 中重新打开安装”。

<a id="claude-code"></a>
### Claude Code

在“本机已安装”下打开 Claude Code 的开关即可在笔记中提问。如需在 Claude Code 自身中使用 IncarnaMind，展开“也在 Claude Code 中直接使用 IncarnaMind”并点击“在 Claude Code 中配置…”（尚未安装时先点击“安装”并点击“刷新”）：IncarnaMind 会写入 `~/.claude.json`（先在“详情”中预览），保留其余内容并在断开前留一份备份，同时安装技能。新开会话后 `/mcp` 即可看到 IncarnaMind；若文件无法修改，则复制终端命令。

<a id="codex"></a>
### ChatGPT（桌面应用）和 Codex（命令行程序）

一份设置（`~/.codex/config.toml`）同时适用于两者。已安装 Codex 时，在“本机已安装”下打开 Codex 开关即可在笔记中提问，展开“也在 Codex 中直接使用 IncarnaMind” → 点击“在 Codex 中配置…”可写入 `~/.codex/config.toml`。仅使用 ChatGPT 桌面应用（或未安装 Codex）时，点击“ChatGPT”旁的“连接”。新开会话即可使用；网页版 ChatGPT 无法连接 IncarnaMind。连接后可立即点“撤销”恢复。

<a id="cursor"></a>
### Cursor

点击“连接”。Cursor 会打开并询问是否安装 IncarnaMind：点击“安装”。

<a id="vscode"></a>
### VS Code

配合 GitHub Copilot 使用。点击“连接”：IncarnaMind 会把自己添加到 Copilot 自己的 MCP 设置 `~/.copilot/mcp-config.json` 中（VS Code 的 [MCP 配置页面](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) 指定新设置使用这个文件），并先让你看到要添加的内容。与 VS Code 的配置文件设置不同，这个文件不会同步到你的其他电脑。在 Copilot Chat 的智能体模式中使用 IncarnaMind。连接后可立即点击“撤销”恢复原样。

<a id="opencode"></a>
### OpenCode

在“本机已安装”下打开 OpenCode 开关即可在笔记中提问，再用“在 OpenCode 中配置…”（未检测到时点“连接”）：IncarnaMind 会复制一行命令 `opencode mcp add incarnamind --global …`（[文档](https://opencode.ai/docs/mcp-servers/)）。把它粘贴到终端（Windows 中为 PowerShell）中运行，然后重新启动 OpenCode。这行命令适用于 OpenCode 2；OpenCode 1 的 `mcp add` 会逐项提问，请改用“其他智能体”。

<a id="openclaw"></a>
### OpenClaw

点击“连接”：IncarnaMind 会复制一行命令 `openclaw mcp add incarnamind --command … --no-probe`（[文档](https://docs.openclaw.ai/cli/mcp/registry)）。把它粘贴到终端（Windows 上用 PowerShell）中运行。`--no-probe` 会直接保存 IncarnaMind 而不先试连，因为 OpenClaw 的 Gateway 运行时不会试连服务器。

<a id="antigravity"></a>
### Antigravity

Google AI Pro 和 Ultra 订阅用户的接入方式。已安装 `agy` 时，在“本机已安装”下打开 Antigravity 开关即可在笔记中提问，再用“在 Antigravity 中配置…”（否则点“连接”）：IncarnaMind 会把自己添加到 Antigravity 的 MCP 设置 `~/.gemini/config/mcp_config.json` 中（路径见 Google 的 [MCP 说明页](https://www.antigravity.google/docs/mcp/)），并先让你看到要添加的内容。在 Antigravity 中打开智能体面板的 MCP Servers 菜单，确认 IncarnaMind 已列出，然后新开一个对话。

如果这台电脑上安装了 Antigravity 命令行程序（`agy` 1.5.20 或更高版本），你也可以直接在笔记底部向 Antigravity 提问。IncarnaMind 会在对话自己的文件夹里运行 `agy acp`，只附加本次会话的服务（运行期间会停用常驻的 `incarnamind` 条目），并在它在笔记和资料库之外操作前先向你询问。只安装了 Antigravity IDE 桌面应用、没有 `agy` 命令行时，只能在它自己的窗口中使用，不会在笔记中提供。Antigravity 不提供隔离后台核对；点击“核对”会在笔记对话中请它核对。Word 文件可以在卡片上点击“作为笔记核对”，用同样的方式核对。

<a id="gemini-cli"></a>
### Gemini CLI

适用于 Gemini Code Assist 标准版和企业版；Google AI Pro 和 Ultra 订阅用户请用上面的 Antigravity。在“本机已安装”下打开 Gemini CLI 开关即可在笔记中提问，再用“在 Gemini CLI 中配置…”（未检测到时点“连接”）：IncarnaMind 会复制一行命令 `gemini mcp add -s user …`（[文档](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md)）。把它粘贴到终端（Windows 上用 PowerShell）中运行，然后重新启动 Gemini CLI；输入 `/mcp` 即可看到 IncarnaMind。

安装了 Gemini CLI `0.71.1` 或更高版本时，你也可以直接在笔记底部向 Gemini CLI 提问。IncarnaMind 会在对话自己的文件夹里运行 `gemini --acp`，通过 `--allowed-mcp-server-names incarnamind_note`（以及 `INCARNAMIND_HOSTED_RUN=1`）只启动本次会话的服务而不写入工作区 `.gemini/settings.json`，附加本次会话的服务（`incarnamind_note`），并在它在笔记和资料库之外操作前先向你询问。Gemini CLI 不提供隔离后台核对；点击“核对”会在笔记对话中请它核对。Word 文件可以在卡片上点击“作为笔记核对”，用同样的方式核对。

<a id="devin"></a>
### Devin Desktop（原 Windsurf）

点击“连接”：IncarnaMind 会复制它的设置。在 Devin Desktop 中打开 Customize → MCPs，选择 This computer，打开它的配置文件，把 IncarnaMind 的条目加到 `mcpServers` 下（[文档](https://docs.devin.ai/desktop/cascade/mcp)）。IncarnaMind 不会自己写这个文件：它文档中的示例带有注释。

<a id="cline"></a>
### Cline

点击“连接”：IncarnaMind 会把自己添加到 Cline 的 MCP 设置 `~/.cline/data/settings/cline_mcp_settings.json` 中，Cline 的 IDE 扩展、CLI 和 SDK 共用这个文件（[文档](https://docs.cline.bot/cline-cli/configuration)），并先让你看到要添加的内容。连接后可立即点击“撤销”恢复原样。

<a id="kilo-code"></a>
### Kilo Code

点击“连接”。在 Kilo Code 中打开 Settings → MCP，选择 Add Server → Local (stdio)（[文档](https://kilo.ai/docs/automate/mcp/using-in-kilo-code)），按 IncarnaMind 显示的命令、参数和环境变量逐项填写，每项都有自己的“复制”。

<a id="zed"></a>
### Zed

点击“连接”：IncarnaMind 会复制它的设置。在 Zed 中打开 Settings → AI → MCP Servers，选择 Add Server → Add Local Server（[文档](https://zed.dev/docs/ai/mcp)），用它替换示例内容，然后确认。IncarnaMind 不会写 Zed 的设置文件，因为其中可以有注释。

<a id="trae"></a>
### Trae

点击“连接”：IncarnaMind 会复制它的设置。在 Trae 中打开“设置 → MCP”，选择“添加 → 手动添加”，粘贴后点击“确认”（[文档](https://docs.trae.cn/ide_add-mcp-servers)）。Trae 不接受含空格的命令，所以只有 IncarnaMind 自己的路径中没有空格时才可用。

<a id="qoder"></a>
### Qoder

点击“连接”：IncarnaMind 会复制它的设置。在 Qoder 中打开 Qoder IDE Settings → MCP → My Servers，点击“+ Add”，把 IncarnaMind 的条目加到打开的文件里，然后保存（[文档](https://docs.qoder.com/user-guide/chat/model-context-protocol)）。

<a id="codebuddy"></a>
### CodeBuddy

点击“连接”：IncarnaMind 会复制它的设置。在 CodeBuddy 中点击对话面板右上角的设置按钮，进入 MCP 标签页，添加 MCP，粘贴后保存（[文档](https://www.codebuddy.cn/docs/cli/mcp)）。

<a id="qwen-code"></a>
### Qwen Code

在“本机已安装”下打开 Qwen Code 开关即可在笔记中提问，再用“在 Qwen Code 中配置…”（未检测到时点“连接”）：IncarnaMind 会复制一行命令 `qwen mcp add --scope user …`（[文档](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/mcp.md)）。把它粘贴到终端（Windows 上用 PowerShell）中运行，然后重新启动 Qwen Code。

<a id="kimi-code"></a>
### Kimi Code

在“本机已安装”下打开 Kimi Code 开关即可在笔记中提问，再用“在 Kimi Code 中配置…”（未检测到时点“连接”）：IncarnaMind 会把自己添加到 Kimi Code 的 MCP 设置 `~/.kimi-code/mcp.json` 中（[文档](https://www.kimi.com/code/docs/kimi-code-cli/customization/mcp.html)），并先让你看到要添加的内容。然后重新启动 Kimi Code。连接后可立即点击“撤销”恢复原样。

<a id="goose"></a>
### Goose

IncarnaMind 可在笔记的对话里直接以手动批准模式运行 Goose（`goose acp`，1.61.1 或更高版本）。如需在 Goose 自身中使用 IncarnaMind，请运行 `goose configure`，添加命令行扩展，按“技术细节”逐项填写（[文档](https://goose-docs.ai/docs/getting-started/using-extensions/)）。

<a id="workbuddy"></a>
### WorkBuddy

点击“连接”：IncarnaMind 会把自己添加到 WorkBuddy 的 MCP 设置 `~/.workbuddy/mcp.json` 中（路径见 WorkBuddy 的 [MCP 指南](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide)），并先让你看到要添加的内容。在 WorkBuddy 的“设置 → MCP”中查看：状态为绿色即已连接。

<a id="minimax-code"></a>
### MiniMax Code

点击“连接”：IncarnaMind 会复制它的设置。在 MiniMax Code 中打开插件管理 → MCP Servers，切换到 JSON，粘贴后保存（[文档](https://code.minimax.io/docs/code/agents/mcp.md)）。

<a id="other"></a>
### 其他智能体

任何能启动本地 MCP 服务器的智能体都可以使用。点击“连接”，也可以给它起个名字：IncarnaMind 会复制它的设置，格式是多数智能体采用的 `mcpServers` 形式（`{ "mcpServers": { "incarnamind": { "command", "args", "env" } } }`）。把它粘贴到你的智能体添加 MCP 服务器的地方，然后重新启动。已连接智能体的“技术细节”可以再次复制这些设置；如果智能体要求分别填写命令、参数和环境变量，它也会逐项显示，每项都有自己的“复制”（屏幕上密钥是隐藏的，复制时会包含密钥）。IncarnaMind 不会写入这些智能体的文件。Cherry Studio 也这样连接，要求分别填写命令、参数和环境变量。

<a id="custom-acp"></a>
如果要在笔记对话中直接运行支持 ACP v1 的命令行 AI，请前往“设置 → AI → 连接其他 AI… → 其他程序…”，输入以 ACP 模式启动该程序的命令（例如 `mytool acp`），再点击“检查并使用”。IncarnaMind 会在隔离的临时主目录中仅发送 ACP `initialize` 进行探测（不调用模型、不创建会话；探测不会阻止该程序自行登录或联网），确认它支持 ACP v1 与按会话传入 MCP 服务器；在 macOS 和 Linux（以及 Windows 上的 `.exe` 程序）上直接启动程序而不经过 shell（Windows 上的 `.cmd` 和 `.bat` 包装脚本会通过 `cmd.exe` 启动）。由于 IncarnaMind 无法读取未知程序的权限模式，笔记输入框下方会提示无法判断该程序行动前是否会先询问你，权限请求会以卡片原样显示该程序提供的全部选项（包括持久选项，由该程序保存在它自己的设置中）。后台核对与通话助手不会使用该程序。

只能在互联网上使用的聊天应用（网页版 ChatGPT 和 Claude、Gemini、Le Chat、Grok、Microsoft 365 Copilot、扣子、元宝）无法连接 IncarnaMind，因为它只服务这台电脑。

## 技能

没有提示时，智能体有时会凭记忆回答，而不去查看你的文档。所以对读取技能的智能体，点击“连接”时还会添加一个简短的技能 `incarnamind`，告诉它何时使用 IncarnaMind。它放在智能体读取技能的文件夹中，智能体读取共享文件夹时就放在共享文件夹：

- `~/.agents/skills/`，多个智能体共用：Codex 和 ChatGPT 桌面应用（[文档](https://learn.chatgpt.com/docs/build-skills)）、Cursor（[文档](https://cursor.com/docs/context/skills)）、OpenCode（[文档](https://opencode.ai/docs/skills/)）、OpenClaw（[文档](https://docs.openclaw.ai/tools/skills)）、Gemini CLI（[文档](https://geminicli.com/docs/cli/skills/)）、Devin Desktop（[文档](https://docs.devin.ai/desktop/cascade/mcp)）、Kilo Code（[文档](https://kilo.ai/docs/customize/skills)）、Qwen Code 和 Kimi Code
- Claude Code：`~/.claude/skills/`（[文档](https://code.claude.com/docs/en/skills)）
- VS Code：`~/.copilot/skills/`（[文档](https://code.visualstudio.com/docs/copilot/customization/agent-skills)）
- Antigravity：`~/.gemini/config/skills/`（[文档](https://www.antigravity.google/docs/skills)）
- Cline：`~/.cline/skills/`；Qoder：`~/.qoder/skills/`；CodeBuddy：`~/.codebuddy/skills/`

技能只添加一次：如果智能体已经在它的另一个文件夹里读到它（Cursor 也读取 Claude Code 的文件夹），就不会再添加一份。IncarnaMind 会让它写入的那份保持最新：应用启动时和你连接智能体时，你没改过的那份会用当前的内容重写，它写入过的每个文件夹都一样。你改过的那份保持原样，对应智能体在“设置 → AI”中的那一行会提示技能已过期，并提供“替换…”；替换会先询问，因为你的修改会丢失。点击“断开连接”（或“撤销”）后，只要没有其他已连接的智能体读取那个文件夹，就会删除 IncarnaMind 写入的那份，不论它是哪个版本；你改过的那份会保留，设置中会说明它在哪里。其他智能体可在“技术细节”中点击“复制技能”：把它保存为 SKILL.md，放进智能体技能文件夹中名为 `incarnamind` 的文件夹。

## 遇到问题时

你的智能体会把 IncarnaMind 的提示原样告诉你。

- **“IncarnaMind 没有打开”**：打开 IncarnaMind；如果“设置 → AI”的“你的 AI”里显示“连接 AI 智能体”已关闭，就把它开启，然后重新启动智能体，或让它重新连接 IncarnaMind。
- **“这个智能体还不能读取任何文档”**：在“设置 → AI → 文件夹…”中为它选择文件夹。
- **“智能体已暂停”**：在“设置 → AI”中关闭“所有内容都留在这台电脑上”。
- **“这个智能体已与 IncarnaMind 断开连接”**：它已断开连接，重新点击“连接”即可。

移动或重新安装 IncarnaMind 后，请重新连接智能体。登录、安装或 PATH 问题见[常见问题排查](troubleshooting.zh-CN.md)。

## 技术细节

IncarnaMind 是一个通过 stdio 运行的 MCP 服务器。命令是以 Node 方式运行的 IncarnaMind 应用本身，加上一个小脚本，它通过本机套接字把所有请求转给正在运行的应用；环境变量中是套接字的位置和这个智能体的密钥。它同时支持当前的 MCP 版本（2026-07-28）和上一版本。

只有在早先版本的 IncarnaMind 中设置过 AI 模型时，才会列出 `check_mind`。工具包括：`search`、`read_passages`、`cite`、`check_citations`、`show_citation`、`list_minds`、`read_mind`、`propose_changes`、`create_mind`、`check_this_note`、`check_mind_yourself`、`report_check`、`check_mind`、`run_analysis`、`publish_canvas`、`read_canvas`、`update_canvas`、`hand_over_file`、`save_as_word`、`read_deck`、`propose_deck_changes` 和 `read_request`。`read_passages` 从开头读取一篇文档：不超过约 8,000 个 token 时一次读完（一小时的访谈分两三部分），更长的逐部分读取，每部分都写明从哪个段落接着读，最后一部分之前还会说明这篇文档还有多少个段落没读；每个段落都保留内部 ID 和位置，可以像搜索到的段落一样引用。两部分之间文档有了改动时，会说明这一点，需要从开头重新读取。给出一个段落时，读取这个段落及其前后各最多三个段落；要求更多时给出三个，并写明从哪个段落接着读。给出一个文件夹（`folderId`）或多篇文档（`documentIds`）时，把它们一起按编号分成几部分读取，每个段落只出现一次，智能体可以在同一轮里请求所有部分：`list_minds` 会写明每个文件夹中的文档分成几部分，并给出读取它们所用的 plan。不带 plan 请求第 1 部分会另行划分一份，之后的每一部分都用它的第 1 部分给出的 plan 读取，所以读取同一批文档的两个智能体不会混用彼此的部分。各部分包含划分时已读取的文档，并在每一部分写明此后读取完成或有改动的文档及读取方法；某部分的 plan 已不再保留时（例如应用重新启动后），请求它会被拒绝并说明该怎么做，绝不会按另一份划分作答。智能体需要从许多文档中找出同样几项数据时，用 `search` 加 `phrases`（最多八个短语），就能得到它能读取的每篇文档中含有这些短语的句子原文，附 `[cite:…]` 和位置，按文档分组（每个短语最多列出三句，并写明还有几句）；还会写明每篇文档缺少哪些短语，以及每个短语有多少篇文档含有、多少篇没有。句子按顺序含有短语中的词，即使词与词之间夹着数字、名称或几个词，也算含有这个短语；“the”“in”这类小词可以没有，写成几句话的短语会逐句查找。没有任何文档含有的短语只说明一次，并说明应改为发送什么；只有部分文档含有的短语，才会逐篇列出缺少它的文档。仍在读取、无法读取或没有文字的文档，绝不会被算作缺少某个短语：`search`、按部分读取和 `list_minds` 会单独列出它并说明原因，并写明已读取了多少篇文档；单独读取它时会说明它为什么未被读取。`read_request` 让智能体读取你在 IncarnaMind 中交给它的请求的其余内容（见上文“在智能体中提问”）：笔记的名称和内部 ID、需要留意的句子及各自的核对结论，以及要改什么、什么不要动；会议则是转写稿的内部 ID 和整理纪要的要求。每条请求只能读取一次，只有你交给的那个智能体能读取，而且只在它能读取这篇笔记时；给出笔记名称时读取关于这篇笔记的请求，否则读取最新的一条。`list_minds` 列出它能读取的每个文件夹及直接放在其中的内容，包括其中的页面（每个页面的标题、内部 ID、版本号和最后修改时间），位于其他文件夹中的文件夹会写明路径（“Coast / Engineering”），并标出含有会议或语音备忘的笔记，写明开始的时间和转写稿的 ID，智能体可以像读取其他文档一样搜索、读取和引用这份转写稿；在这个列表和各项计数中，转写稿不算单独的文档。除 `propose_changes`、`create_mind`、`check_mind_yourself`、`report_check`、`check_mind`、`publish_canvas`、`update_canvas`、`hand_over_file`、`save_as_word` 和 `propose_deck_changes` 外都是只读的；只有你为这个智能体勾选了“允许它在这些文件夹中新建和修改笔记”，这十个工具才能使用。即便如此，智能体也无法自行更改你的文档：对于演示文稿（`.pptx`），`read_deck` 读取幻灯片与形状，`propose_deck_changes` 排队提出修改建议，等你确认后才写入文件本身（写入前先保留文件原样，即使重启 IncarnaMind 也能一步恢复）；对于笔记，它先用 `read_mind` 加 `named` 读取笔记，每个段落都有名字（¶1、¶2……；笔记开头的标题是 ¶0），每张表格也有名字，写在它的各行之前，表格里的每个单元格另有自己的名字，再为每处修改写明对应的段落（¶3 改写 ¶3，加上 `remove` 则删除 ¶3；¶3+ 在 ¶3 之后添加）。它的修改会立即写入笔记，每处都可以用 ⌘Z 撤销，修改前的版本保存在笔记的“版本列表”中，只有 IncarnaMind 给它的 `[cite:…]` 才会成为引用，并且会重新核对；会改写你自己写的大部分内容的修改会留在原处等你选择“应用”或“放弃”（在笔记对话里修改另一篇你的笔记时也仍会等你确认）。你正在看这篇笔记时，修改处上方会显示一行提示和“撤销”；笔记不在前台或已关闭时，侧边栏底部会说明改了什么并附“打开”，IncarnaMind 打开时它新建的笔记会在你所在标签页之后的标签页中打开。在它自己写的笔记中，`read_mind` 会标出含有你写的文字的段落；它基于旧版本或在你正在打字、输入法组字时发来的修改会被拒绝，不会覆盖或打断你的输入。`create_mind` 用名称和 Markdown 在你所选的文件夹中新建一篇笔记：笔记会立即出现，不改动已有的笔记，“⋯”菜单中会写明由哪个智能体在何时写入。其中的文字算作他人所写，每个智能体每小时最多新建 20 篇笔记。这段 Markdown 中单独占一行的图片 `![说明](…)` 会作为图片保留在笔记中：可以是按完整路径给出的 PNG、JPEG、GIF、WebP 或 SVG 文件（SVG 会绘制成 PNG 保存，其中的脚本不会运行），只在这次调用指明时，用读取页面文件的同一方式在原处读取（不经过符号链接，也不读取文件夹或设备）；也可以是以 `data:` URL 内嵌的图片。每张图片最多 1 MB，每次调用最多 10 张。无法保留的图片在笔记中留一行说明原因，智能体也会收到说明。图表是一张数据表格，每个数字都带引用，表格正下方紧跟一个 ```` ```chart ```` JSON 代码块，写明图表类型和标题：IncarnaMind 用这张表格在笔记中绘制图表，每个数值保留所在单元格的引用，笔记的核对也像核对句子一样核对它。`propose_changes` 在它添加的段落中同样支持图片和图表；`read_mind` 会在原位置显示每张图片（不含图片数据）和每个图表，并像段落一样给它编号，修改时可以替换或删除它：旧的和新的算作同一处修订。如果修改改正了某个表格，由这个表格生成的图表会像点“更新”一样按改正后的表格重画。笔记的每个标签页都以一个写有标签页标题的 ```` ```tab ```` 代码块开始：`read_mind` 这样显示，`create_mind` 和 `propose_changes` 也这样写入。`publish_canvas` 用标题、HTML 和所用文件的完整路径发布一个页面，放在你所选的某个文件夹中；选了“不在文件夹中”时也可以不放进文件夹，这时只有这个智能体能读取它。IncarnaMind 只读取这次调用中指明的文件：图片、字体、样式表、脚本或数据文件（CSV、JSON 或文本），每个都在原处读取，不经过符号链接，也不读取文件夹或设备；单个文件最多 10 MB，每个页面最多 50 个文件、共 25 MB，HTML 除去内嵌图片最多 2 MB。这些文件会复制到 IncarnaMind 的数据文件夹（`Canvases/`）中；智能体没有文件的图片以内嵌方式写在页面里。`read_canvas` 给出页面的 HTML、版本号，以及其中文件的名称、类型和大小；`update_canvas` 在它读取的版本上生成新版本，已有更新的版本时会被拒绝；每个版本都会保留，每个智能体每小时最多发布 60 个版本。`hand_over_file` 接收智能体自己做的演示文稿（.pptx）、工作簿（.xlsx）、Word 文件（.docx）或 PDF，按它在这台电脑上的完整路径，放进你选的某个文件夹或不放进文件夹：IncarnaMind 用读取页面文件的同一个读取器只读取那一个文件（最大 50 MB），在数据文件夹（`Handed files/`）里保留每一版的副本，把它作为资料库里的一个文档，并为它的核对建一篇笔记，像“核对别人的文件”那样核对：演示文稿逐张幻灯片核对，连同标题和备注；工作簿一次核对所有工作表，每个公式都重新计算。只要这个文档还在资料库或回收站里，副本就保留；你彻底删除它或在回收站满 30 天后一并删除（删不掉的副本会在之后的清理和下次启动时再试）。交付时 IncarnaMind 不会写入智能体所给路径上的文件（你仍可以在 IncarnaMind 中亲手编辑演示文稿，或确认 AI 提出的修改；文件在你的关联文件夹中时会写入它，写入前会先保留原样以便一步恢复）。核对等你在这篇笔记上点**核对**，或让你的智能体核对；只有在“设置 → AI”中开启了**自动核对你自己的 AI 写入的内容**，文件交来后才立即核对：用你在 IncarnaMind 中选择的 AI 模型，只在不需要问你任何事时进行；没有设置模型时，会请智能体像核对自己写的笔记那样自己核对这个文件（先 `check_mind_yourself`，再 `report_check`）。智能体会得到需要留意的地方、它在文件中的位置（幻灯片、页或工作表）以及文档的说法。同一路径再次提交就是同一项：内容不同时成为下一版并各自核对，内容相同时告诉它核对进行得如何，之前失败的核对会再试一次。你可以从菜单里把文件取出来：智能体自己的文件还在原处、内容也是当前显示的版本时，可以**在 Word 中打开**（或 Excel、PowerPoint）和**在访达中显示**（Windows 和 Linux 上是**在文件夹中显示**）；**另存一份…**始终可用，它把这一版原样保存到你的保存位置，不带任何核对内容。你自己在其他应用中改了智能体的文件并保存后，只要你带着它回到 IncarnaMind 的窗口、打开它或它的菜单、核对它、就它提问或把它取出来，IncarnaMind 就会再次读取那一个文件并显示下一版，在“版本列表”中标为**文件在电脑上改过**：这一版不是谁提交的，所以即使开启了上面的设置，在你点**核对**之前也不会核对，仍然成立的结果会保留。智能体之后提交同样的内容，不会再多出一版。你的关联文件夹中的文件，会作为这个关联文件夹里的文档本身提交，不另存副本。你暂停了这个关联文件夹时，或者智能体读取不到这个文档时，IncarnaMind 会拒绝这次提交，什么也不保留：文档所在的文件夹没有与它共享，或者文档不在文件夹中而你没有给它“不在文件夹中”（关联文件夹中的文档在关联时生成的同名文件夹里，新文件也会进入这个文件夹，拿到这个文件夹的智能体就能读取它们；在它的菜单里关闭“归为一个文件夹”后，它们在你归入文件夹之前都不在文件夹中）。智能体会收到原因，但看不到它无法读取的文件夹的名称。下一版中与上一版相同的说法，只要结果仍然成立（文字、核对时一并参照的内容未改：演示文稿是文件中的整张幻灯片，工作簿是文件中的整张工作表，其他文件是上方的标题和上下文；所依据的文档也未变），就沿用原来的结果，只重新核对改动过的部分：演示文稿只重新核对改动所在的那张幻灯片，工作簿只重新核对改动所在的那张工作表。结果只有在智能体能读取它所依据的文档时，对这个智能体才成立：所依据的文档有了变动，或被你放到了智能体读取不到的地方，就会先重新核对，再告诉智能体；这一点同样适用于 `check_mind` 和 `check_mind_yourself`。核对卡片写明是哪个智能体提交的、这是第几版、有多少条说法沿用了结果，可一键重新核对全部说法，并可打开其他版本；在卡片上“在智能体中提问”，会请智能体改好文件再重新提交。`save_as_word` 用 IncarnaMind 自己的“导出 › Word”和你的导出设置，把智能体能读取的笔记，或它带 `[cite:…]` 写的 Markdown，生成 Word 文件（.docx），每条引用成为脚注，智能体不必自己做文件。文件里只有智能体能读取的内容：批注、核对批注、“由某人核对”的记录和待处理的修订都不会写进去；文件会写出智能体读取不到的文档时（在引用的脚注、数据分析的说明或计算得出的数字的来源中），不会生成文件，并告诉智能体原因：文件夹没有共享给它、文档已不在你的资料库中，或者是你的资料库本身的事实。文件像“导出 › Word”那样保存在你的保存位置（内容相同时就是之前保存的那个文件，内容改了则在旁边另存一个新文件）；需要先问你新文件保存到哪里时，外部智能体会被告知你要在“设置 › 通用”中选择什么，只有笔记自己的对话才会问你。它像提交的文件一样保存和核对：同一篇笔记或同一名称在同一个文件夹中再次生成就是它的下一版；在它的核对上“在智能体中提问”，会请智能体改好笔记或文字后重新生成。磁盘上已有的 Word 文件用 `hand_over_file` 提交。每个智能体每小时最多提交或生成 60 个文件。只有 IncarnaMind 给这个智能体的 `[cite:…]` 写在页面正文中，才会成为引用，每条都能在 IncarnaMind 中打开对应的段落。页面可以运行脚本，但不联网：不从互联网或这台电脑加载任何内容，也不保存任何内容；它链接的网站只有在你点击“在浏览器中打开”时才会在浏览器中打开。智能体写好笔记或修改自己写的笔记后，`create_mind` 和 `propose_changes` 会告诉它笔记中有几句还没有核对结果，并按同一项设置说明这些句子是等你核对，还是要它在结束前核对；笔记上会显示有几句未核对，并有**核对**按钮。你让它核对时，或这项设置开启时，智能体用它自己的模型核对自己写的笔记：`check_mind_yourself` 把笔记中的句子和 IncarnaMind 自己核对时用的判断规则交给它，智能体对照笔记所在文件夹中的文档逐句判断，再用 `report_check` 把结果交回。这个过程中 IncarnaMind 不向任何模型发送内容，也不需要设置模型。IncarnaMind 会确认每条结果所依据的引文一字不差地出现在文档中，然后在笔记中打上标记；判为“有依据”或“矛盾”却没有可确认引文的句子，标为“未核对”，每个标记的卡片会写明是哪个智能体判断的。没有段落直接写明的数字，由智能体自己推算，并在 `report_check` 中附上推算过程：用到的每个数字及其引文所在的 `[cite:…]`、对这些数字的算式，以及算出的数字。IncarnaMind 确认每个数字出现在对应的引文中、算式确实得出这个数字，然后像核对自己的推算结果那样标记，并附上这段推算过程；推算过程对不上时不做任何标记。处理表格的行或列表时，智能体可以用 `run_analysis` 在 IncarnaMind 的沙盒中运行 Python，处理它的文件夹中整个表格或 CSV 文件，或处理它可读取的文档、文件夹和笔记的列表，列表的行不会发给它，只发送代码算出的数字。每次运行都有一个 ID，`report_check` 中写明这个 ID 的结果也会这样标记；但这次运行必须是这个智能体在这次核对中做的，且没有读取它现在无权读取的内容，否则不做任何标记。`check_mind` 则是 IncarnaMind 自己的核对，在你要求智能体这样做时使用。它按“核对”的方式核对智能体自己写的笔记：其中每个说法，不论有没有引用，都对照笔记所在文件夹中的文档，用你在 IncarnaMind 中选择的 AI 模型核对。你会在笔记中看到每个标记；智能体拿到的数量和笔记页面上显示的一致：需要留意、未核对、可添加引用、有依据，以及作者的判断各多少句。前三类的每一句还附上所属的类别；有段落可依据的，再附上文档中对应的说法和一个可用来引用的标记，所以智能体告诉你的，就是笔记页面上看到的。对可添加引用的句子，这个标记指向的是还没引用的那个段落。文档支持、但这句话的引用还没有包含对应段落的句子算“可添加引用”，既不算“有依据”，也不算“需要留意”。核对只查这个智能体可以读取的文档：如果你让这篇笔记对照其他文档核对，它不会为智能体核对，你自己核对得到的结果也不会告诉它，这些句子对智能体算“未核对”。它不会向你提问：模型尚未设置或未获允许时会被拒绝，达到你的每月花费上限时停止，每个智能体每小时最多发起 20 次核对。
