import type { messages as english } from "../en/consent";

export const messages = {
  "consent.data.analysis-results":
    "你发起的核对为重算数字而运行的数据分析报告（有上限）：输入的名称和大小、行数和列数、警告和错误（含读不成数字的单元格文字）、它算出的数字和表格行、图表和图片的标题、代码中写出的数字、打印的结果，以及文本文件的摘录",
  "consent.data.blocks": "这篇笔记的正文、你写的内容和此前的通话助手回复，不含已排除的内容",
  "consent.data.calendar-request":
    "你的登录信息（续期时发送刷新令牌），以及要读取哪些日历和哪几天；每个日程的标题、时间、参会人的姓名和邮箱以及会议链接会传回，只保存在这台电脑上",
  "consent.data.chat.passages":
    "与问题相关的文档段落；会议中提问时，还会包含最新转写和你所选窗口中的文字",
  "consent.data.checked-sentences":
    "你核对的笔记中的每个句子及其所在段落，以及为它找到或它引用的文档段落，连同所属文档的名称和页码",
  "consent.data.document-names": "最多 50 个可搜索文档的名称、文件夹和标签",
  "consent.data.document-text": "每个文档的文字，每段都带着所属文档的名称；更换模型时会重新发送",
  "consent.data.identifiers": "文档的 DOI 或 arXiv 编号，不含文档的其他任何内容",
  "consent.data.installer-request":
    "此电脑的操作系统与架构信息，发送给 Anthropic 以下载 Claude Code",
  "consent.data.library-counts":
    "句子讲的是资料库本身时，你发起的核对和对你的 AI 所写句子的核对在这台电脑上按 IncarnaMind 自己的文档、文件夹和笔记清单数出的数字，只有数字，不含清单",
  "consent.data.live-transcript":
    "会议转写稿：录制时的实时部分（连同仍在转写、尚未定稿的话），停止录制后整份用于填写笔记",
  "consent.data.meeting-audio": "录制期间的会议音频，包括其他参会者的声音",
  "consent.data.meeting-words":
    "你的名字、要识别的词、每场会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词",
  "consent.data.note-requests":
    "你每次在笔记底部输入框里发送的内容；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息；以及你向通话助手提的问题。Claude Code 会把每段对话保存在这台电脑上，直到你在历史对话中删除、彻底删除它唯一涉及的笔记或断开它（与其他笔记共用的对话会保留）；闲置 30 天的对话它也会删除。在这里撤回会停止正在运行和排队中的请求，但不会删除已保存的对话，也无法收回已经发出的请求及其附带的内容",
  "consent.data.note-requests.antigravity":
    "你每次在笔记底部输入框里发送的内容；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息。Antigravity 会在它自己的文件夹（~/.gemini）里保存每段对话的会话文件，直到你在那里清除；在历史对话中删除会移除 IncarnaMind 里的记录和会话关联。在这里撤回无法收回已经发出的请求及其附带的内容",
  "consent.data.note-requests.codex":
    "你每次在笔记底部输入框里发送的内容；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息；以及你向通话助手提的问题。Codex 会把每段对话保存在这台电脑上，直到你在历史对话中删除、彻底删除它唯一涉及的笔记或断开它（与其他笔记共用的对话会保留）。在这里撤回会停止正在运行和排队中的请求，但不会删除已保存的对话，也无法收回已经发出的请求及其附带的内容",
  "consent.data.note-requests.gemini-cli":
    "笔记标题、你每次在笔记底部输入框里发送的内容、你选中的文字（未选中文字时，为光标所在段落开头的文字，最多 80 个字符）；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制或已暂停时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息。Gemini CLI 会在它自己的文件夹（默认为 ~/.gemini；设置了 GEMINI_CLI_HOME 时，为该变量指向的文件夹）里保存每段对话的会话文件，直到你在那里清除；在历史对话中删除会移除 IncarnaMind 里的记录和会话关联。在这里撤回无法收回已经发出的请求及其附带的内容",
  "consent.data.note-requests.goose":
    "你每次在笔记底部输入框里发送的内容；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息。Goose 会在它自己的数据文件夹里保存每段对话的会话文件，直到你在那里清除；在历史对话中删除会移除 IncarnaMind 里的记录和会话关联。在这里撤回无法收回已经发出的请求及其附带的内容",
  "consent.data.note-requests.custom-acp":
    "你每次在笔记底部输入框里发送的内容；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息。你选择的程序会按它自己的设置保存会话文件；在历史对话中删除会移除 IncarnaMind 里的记录和会话关联。在这里撤回无法收回已经发出的请求及其附带的内容",
  "consent.data.note-requests.kimi-code":
    "你每次在笔记底部输入框里发送的内容；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息。Kimi Code 会在它自己的数据文件夹里的 sessions 子文件夹保存每段对话的会话文件（默认为 ~/.kimi-code/sessions；设置了 KIMI_CODE_HOME 时，为该变量指向的文件夹下的 sessions），直到你在那里清除；在历史对话中删除会移除 IncarnaMind 里的记录和会话关联。在这里撤回无法收回已经发出的请求及其附带的内容",
  "consent.data.note-requests.opencode":
    "你每次在笔记底部输入框里发送的内容；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息。OpenCode 会把每段对话保存在这台电脑上，直到你在历史对话中删除、彻底删除它唯一涉及的笔记或断开它（与其他笔记共用的对话会保留）。在这里撤回会停止正在运行和排队中的请求，但不会删除已保存的对话，也无法收回已经发出的请求及其附带的内容",
  "consent.data.note-requests.qwen-code":
    "你每次在笔记底部输入框里发送的内容；AI 可以读取这篇笔记时，每次还会附带笔记正文、段落编号与版本（笔记超过约 12,000 个字符时，只发送选中内容或光标周围不超过该长度的完整段落，两者都没有时从开头发送）；请求不是核对且未选中文字时，还会附带在这台电脑上从对话可读的文件里搜到的最多 5 处最相关位置（每处含文件路径、行号、位置和最多 240 个字符的文字）；笔记的通话正在录制时，还有转写稿的名称和仍在转写、尚未定稿的话；录制停止后请它整理会议笔记时，还有整份转写稿；程序不再保留这段对话时，还会再次发送较近的消息。Qwen Code 会在它自己的文件夹（~/.qwen/projects）里保存每段对话的会话文件，直到你在那里清除；在历史对话中删除会移除 IncarnaMind 里的记录和会话关联。在这里撤回无法收回已经发出的请求及其附带的内容",
  "consent.data.own-ai-context":
    "在笔记的对话里，Claude Code 按它自己的设置加入的内容：你的 CLAUDE.md 文件、它的记忆、你的技能，以及你自己的服务器、连接器、命令、文件和网页给它的内容，以它的设置允许的为限",
  "consent.data.own-ai-context.antigravity":
    "在笔记的对话里，Antigravity 按它自己的设置加入的内容：你的 GEMINI.md 和 AGENTS.md 文件、技能，以及你自己的工具服务器、命令、文件和网页给它的内容，以它的设置允许的为限。在“自主执行”下，请求开始前选择时 Antigravity 会带上 --dangerously-skip-permissions 启动；无论在开始前选择还是在请求中途切换为“自主执行”，IncarnaMind 都会代为一次性允许标准的权限询问（向你提问时仍会询问，其他询问或 Plan 模式下不会自动允许）",
  "consent.data.own-ai-context.codex":
    "在笔记的对话里，Codex 按它自己的设置加入的内容：你在它自己文件夹里的 AGENTS.md、你的技能，以及你自己的服务器、应用、命令、文件和网页给它的内容，以它的设置允许的为限。这里不使用它的记忆",
  "consent.data.own-ai-context.gemini-cli":
    "在笔记的对话里，Gemini CLI 按它自己的设置加入的内容：你的 GEMINI.md 文件、技能、扩展上下文、钩子，以及命令、文件和网页给它的内容，以它的设置允许的为限。这里只启动 IncarnaMind 的服务器，不启动你的其他工具服务器或扩展服务器",
  "consent.data.own-ai-context.goose":
    "在笔记的对话里，Goose 按它自己的设置加入的内容：你的 .goosehints 文件、扩展，以及你自己的工具服务器、命令、文件和网页给它的内容，以它的设置允许的为限",
  "consent.data.own-ai-context.custom-acp":
    "在笔记的对话里，你选择的程序按它自己的设置加入的内容：你的说明文件、技能，以及你自己的工具服务器、命令、文件和网页给它的内容，以它的设置允许的为限。选择“自主执行”时，IncarnaMind 会代为一次性允许标准的权限询问（向你提问时仍会询问，其他询问或 Plan 模式下不会自动允许）",
  "consent.data.own-ai-context.kimi-code":
    "在笔记的对话里，Kimi Code 按它自己的设置加入的内容：你的 AGENTS.md 文件、技能，以及你自己的工具服务器、命令、文件和网页给它的内容，以它的设置允许的为限",
  "consent.data.own-ai-context.opencode":
    "在笔记的对话里，OpenCode 按它自己的设置加入的内容：你的全局 OpenCode 配置、说明和技能，以及你自己的工具服务器、命令、文件和网页给它的内容，以它的设置允许的为限。这里不使用对话文件夹里的项目配置",
  "consent.data.own-ai-context.qwen-code":
    "在笔记的对话里，Qwen Code 按它自己的设置加入的内容：你的 QWEN.md 文件、技能、记忆，以及你自己的工具服务器、命令、文件和网页给它的内容，以它的设置允许的为限",
  "consent.data.passages": "文档中与请求相关的段落，连同所属文档的名称和页码",
  "consent.data.pictures": "会议中针对画面提问时，所选窗口的一张截图",
  "consent.data.provider-key": "你为此服务添加的密钥，它需要密钥才能使用",
  "consent.data.queries": "你的搜索：你搜索的词，或核对和通话助手搜索的内容",
  "consent.data.references": "每条参考文献原文：作者、标题、年份和 DOI，不含其他内容",
  "consent.data.scoped-minds":
    "共享文件夹的名称、内部 ID 和文档数，以及其中每个文档的名称、类型和内部 ID；智能体列出时，其中笔记的名称、内部 ID 和最后修改时间，以及页面的标题、内部 ID、版本号和最后修改时间；智能体读取时，笔记的部分内容和下一部分的起始位置，或页面的 HTML 及其中文件的名称、类型和大小；以及它的代码在这台电脑上根据这些名称和类型算出的数字，不含列表本身",
  "consent.data.scoped-passages":
    "所选文件夹中文档的段落，每段连同文档名称和内部 ID、位置及该段的内部 ID；读取某段前后内容时，还会发送相邻段落的内部 ID；搜索时还会发送结果的页码和是否还有更多；以及 IncarnaMind 在这台电脑上为它推算的结果：根据它引用的数字推算，或用代码处理这些文件夹中的表格或 CSV 文件（代码给出的数字、表格和打印的文字）",
  "consent.data.search-terms": "你搜索的内容：关键词和筛选条件，例如年份。",
  "consent.data.selection": "你选中的文字及其所在段落，每次提出要求时发送",
  "consent.data.source-quotes":
    "选中文字中引用所指的文档引文，在修改会改写或删除带引用的文字时发送",
  "consent.data.verified-document": "你要核对的文档中的句子，用于找出需核对的说法",
  "consent.data.watched-sentences": "文档有新版本后，所在文件夹中笔记里带引用的句子，用于查找矛盾",
  "consent.data.web-searches": "早期版本中联网搜索的内容",
  "consent.data.work-ids":
    "你添加的每项资料的标识：DOI、arXiv、PubMed、说明书 ID、NCT 编号或法规引用",
  "consent.data.worked-figures":
    "你核对的句子中算出的数字：标签、公式、输入和结果，每个输入连同引文、文档名称和位置（工作簿中的数字为其经过的单元格和公式）；数据分析算出的数字为标签和单位、上方的标题，以及所用的列和行",
  "consent.data.writing": "你正在写的段落，每次在段落末尾停顿时发送",
  "consent.data.writing-passages": "文档中最多 8 个匹配的段落，含文档名称和位置",
  "consent.dialog.allow": "允许",
  "consent.dialog.body": "为了{purpose}，IncarnaMind 会向 {service} 发送：",
  "consent.dialog.bodyMore": "为了{purpose}，IncarnaMind 还将向 {service} 发送：",
  "consent.dialog.decline": "不允许",
  "consent.dialog.note": "在你允许之前不会发送任何内容。",

  "consent.dialog.title": "向 {service} 发送数据？",
  "consent.flow.agent-install": "安装 Claude Code",
  "consent.flow.agent-install.purpose": "从 Anthropic 下载并安装 Claude Code 到你的用户文件夹",
  "consent.flow.agents": "你的 AI 智能体",
  "consent.flow.agents.purpose": "让你的 AI 智能体读取并引用你的文档",
  "consent.flow.calendars": "日历",
  "consent.flow.calendars.purpose": "显示日历中即将开始的会议",

  "consent.flow.chat": "会议与通话助手",
  "consent.flow.chat.purpose": "在通话中提供帮助并撰写会议笔记",
  "consent.flow.checks": "核对",
  "consent.flow.checks.purpose": "对照你的文档核对句子、笔记和文档",
  "consent.flow.decision-checks": "决策模型核对",
  "consent.flow.decision-checks.purpose": "核对笔记时，先于你的 AI 模型读每个句子",
  "consent.flow.edits": "用 AI 编辑",
  "consent.flow.edits.purpose": "按你的要求修改选中的文字",
  "consent.flow.embeddings": "文档搜索",
  "consent.flow.embeddings.purpose": "按含义搜索你的文档",
  "consent.flow.find-sources": "查找资料",
  "consent.flow.find-sources.purpose": "查找论文等资料，并添加你选中的",
  "consent.flow.hosted-agents": "在后台运行你的 AI",
  "consent.flow.hosted-agents.purpose":
    "在你点“核对”、在笔记底部提问或在通话中使用通话助手时，在这台电脑上启动你自己的 AI",
  "consent.flow.hosted-agents.purpose.antigravity":
    "在你于笔记底部提问时，在这台电脑上启动 Antigravity",
  "consent.flow.hosted-agents.purpose.gemini": "在你于笔记底部提问时，在这台电脑上启动 Gemini CLI",
  "consent.flow.hosted-agents.purpose.goose": "在你于笔记底部提问时，在这台电脑上启动 Goose",
  "consent.flow.hosted-agents.purpose.customAcp":
    "在你于笔记底部提问时，在这台电脑上启动你选择的程序",
  "consent.flow.hosted-agents.purpose.kimi": "在你于笔记底部提问时，在这台电脑上启动 Kimi Code",
  "consent.flow.hosted-agents.purpose.noteAndCheck":
    "在你点“核对”或在笔记底部提问时，在这台电脑上启动你自己的 AI",
  "consent.flow.hosted-agents.purpose.opencode":
    "在你点“核对”或在笔记底部提问时，在这台电脑上启动 OpenCode",
  "consent.flow.reference-check": "参考文献核对",
  "consent.flow.reference-check.purpose": "核对参考文献列表中的作品是否存在",
  "consent.flow.reference-lookup": "引用信息查询",
  "consent.flow.reference-lookup.purpose": "补全文档的引用信息",
  "consent.flow.rerank": "重新排序",
  "consent.flow.rerank.purpose": "把最好的搜索结果排在前面",
  "consent.flow.suggestions": "写作建议",
  "consent.flow.suggestions.purpose": "建议你接下来可以怎么写",
  "consent.flow.transcription": "会议转写",
  "consent.flow.transcription.purpose": "把会议中说的话转成文字",
  "consent.flow.web-search": "联网搜索",
  "consent.flow.web-search.purpose": "联网搜索（早期版本）",
  "consent.settings.askAgain": "重新询问",
  "consent.settings.revoke": "停止允许",
  "consent.settings.status.accepted": "已允许",
  "consent.settings.status.declined": "未允许",
  "consent.settings.status.not-asked": "尚未询问",
  "consent.settings.status.sendsMore": "会再次询问：发送的内容有所增加",
  "consent.settings.status.sendsMoreWhat": "允许之后才会发送：{what}",
  "consent.settings.status.sendsMoreWhat.separator": "；",

  "consent.settings.title": "发送给其他服务的数据",
} satisfies Record<keyof typeof english, string>;
