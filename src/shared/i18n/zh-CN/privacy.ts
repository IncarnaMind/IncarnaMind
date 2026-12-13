import type { messages as english } from "../en/privacy";

export const messages = {
  "privacy.aiUse.body": "记录 AI 的写入、回答、搜索和核对。",
  "privacy.aiUse.clear": "清除记录",
  "privacy.aiUse.cleared": "已清除 AI 使用记录。",
  "privacy.aiUse.entries": "共 {count} 条",
  "privacy.aiUse.private":
    "留在这台电脑上：不会发送任何一条记录。开启使用数据后，每周发送核对次数。",
  "privacy.aiUse.title": "AI 使用记录",
  "privacy.changeAnyTime": "你可以随时在“设置”的“隐私”中更改。",
  "privacy.crashReports.body": "开启前不会发送，也绝不含你的文字。",
  "privacy.crashReports.body.details":
    "报告包含错误内容、出错的代码位置和时间、应用版本、操作系统及其版本、电脑的芯片类型和型号系列、处理器数量和内存大小，以及 IncarnaMind 运行所用的 Electron、Chrome 和 Node 版本。文件路径、文档文本、笔记、问题和回答都会先移除，也不会保存 IP 地址。",
  "privacy.crashReports.title": "崩溃报告",
  "privacy.crashReports.toggle": "发送崩溃报告",
  "privacy.flows.allow": "允许",
  "privacy.flows.allowFlow": "允许“{flow}”",
  "privacy.flows.byDefault.since": "随发往 {service} 的核对一并开启，始于{date}",
  "privacy.flows.byDefault.unused": "随发往 {service} 的核对一并开启 · 尚未使用",
  "privacy.flows.chosen": "{date}选择 {service} 时已允许",
  "privacy.flows.decided": "{date}{status}",
  "privacy.flows.intro": "你的文件在这台电脑上读取。只有这些服务会收到内容。",
  "privacy.flows.intro.details":
    "没有允许的服务不会收到任何内容，开启“所有内容都留在这台电脑上”时一律不会发送。服务提供该选项时，IncarnaMind 会要求它不要保存你的请求。",
  "privacy.flows.maker": "{model} 是 {maker} 的模型：{service} 会把这些内容转交给 {maker}",
  "privacy.flows.none": "尚未允许任何服务",
  "privacy.flows.partly": "部分用途尚未允许",
  "privacy.flows.sends": "发送：",
  "privacy.flows.stopFlow": "停止允许“{flow}”",
  "privacy.flows.stopped": "已停止允许 {service}",
  "privacy.flows.stoppedFlow": "已停止允许 {service} 用于“{flow}”",
  "privacy.flows.turnOff": "关闭",
  "privacy.flows.turnOffFlow": "关闭“{flow}”",
  "privacy.flows.turnedOff": "已关闭“{flow}”",
  "privacy.intro": "IncarnaMind 不收集任何使用数据。",
  "privacy.intro.usageData": "只有在你同意后，IncarnaMind 才会收集使用数据。",
  "privacy.meetings.words":
    "每场会议的转写会用到你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。用云服务转写时，这些词会随音频一起发送给该服务。",
  "privacy.meetings.wordsHere":
    "每场会议的转写会用到你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。",
  "privacy.ownAiSteps.body": "IncarnaMind 只看到你自己的 AI 在步骤里做的事。",
  "privacy.ownAiSteps.body.details":
    "在笔记的对话里，你自己的 AI 是否读过 IncarnaMind 之外的内容，取决于它在步骤里做的事——Claude Code 仅查找可用工具的步骤，以及 Codex 制定计划的步骤不算。你的设置在没有步骤的情况下交给它的文字（指令文件及其引入的文件、钩子和它自己的记忆），IncarnaMind 看不到，也不会因此隐藏核对原因。",
  "privacy.ownAiSteps.title": "你自己的 AI 的步骤",
  "privacy.runtimeFolder":
    "Microsoft 的模型运行库在这台电脑上的一个文件夹里保存了使用数据，早期版本的 IncarnaMind 可能也写入过。可以放心删除。",
  "privacy.screen.body": "只在本机读取你选择的窗口。",
  "privacy.screen.sendsPicture": "问题需要看图时，还可能发送一张画面。",
  "privacy.screen.sendsText": "你提问时，屏幕文字可能发给所选模型。",
  "privacy.screen.stop": "停止会议录音后，截取的画面和识别出的文字会被删除。",
  "privacy.screen.title": "共享屏幕",
  "privacy.skills.body":
    "技能脚本在这台电脑上运行，可发送它读取的内容。每个脚本运行前都会询问，除非你设为“始终允许”。",
  "privacy.skills.title": "技能脚本",

  "privacy.tabs.general": "通用",
  "privacy.tabs.privacy": "隐私",
  "privacy.traffic.chatgpt-sign-in": "使用 ChatGPT 登录",
  "privacy.traffic.chatgpt-sign-in.tip":
    "通过 OpenAI 登录、续期和退出登录，读取 OpenAI 的签名密钥和订阅可用的模型。提问属于上面的对话数据流。",
  "privacy.traffic.claude-sign-in": "使用 Claude 账号登录",
  "privacy.traffic.claude-sign-in.tip": "通过 Anthropic 登录并续期。提问属于上面的对话数据流。",
  "privacy.traffic.copilot-sign-in": "用 GitHub 登录 Copilot",
  "privacy.traffic.copilot-sign-in.tip":
    "通过 GitHub 登录并续期，读取你的账号名称和订阅可用的模型。提问属于上面的对话数据流。",
  "privacy.traffic.embedding-model": "下载搜索模型",
  "privacy.traffic.embedding-model.tip": "内置搜索模型只下载一次，在第一次有文档需要它时下载。",
  "privacy.traffic.intro": "这些服务不会收到你的任何内容。",
  "privacy.traffic.model-source-copy": "从 IncarnaMind 的副本下载内置模型",
  "privacy.traffic.model-source-copy.tip": "内置模型文件的最后一个来源。不会发送你的任何内容。",
  "privacy.traffic.model-source-hf-mirror": "从 hf-mirror.com 下载内置模型",
  "privacy.traffic.model-source-hf-mirror.tip":
    "内置模型下载前，IncarnaMind 也可能询问 Hugging Face 和这个镜像哪个先响应；镜像先响应时，即使能连接 Hugging Face，也会优先从镜像下载。如果无法连接 Hugging Face，内置模型的文件也可能从这个镜像下载。不会发送你的任何内容。",
  "privacy.traffic.model-source-modelscope": "从魔搭社区下载内置模型",
  "privacy.traffic.model-source-modelscope.tip":
    "内置模型下载前，IncarnaMind 会询问魔搭社区（ModelScope）和 Hugging Face 哪个先响应，以选择从哪里下载。不会发送你的任何内容。",
  "privacy.traffic.off": "关",
  "privacy.traffic.ollama-pull": "下载本地模型",
  "privacy.traffic.ollama-pull.tip": "当你选择本地模型时，Ollama 会从它的模型库下载这个模型。",
  "privacy.traffic.on": "开",
  "privacy.traffic.python-runtime": "下载数据分析用的 Python",
  "privacy.traffic.python-runtime.tip":
    "对整个文件运行数据分析时所用的 Python，只在第一次运行时从此版本的发布地址下载一次。你的文件不会发送出去。",
  "privacy.traffic.remote-connectors": "远程连接器及其登录",
  "privacy.traffic.remote-connectors.tip":
    "连接你的远程连接器的服务器以列出工具，并连接它们指定的登录服务。发送给工具的内容属于上面的连接器数据流。",
  "privacy.traffic.reranking-model": "下载重排序模型",
  "privacy.traffic.reranking-model.tip":
    "有文档可搜索时下载一次内置排序模型；如果这台电脑能用 GPU，还会下载它的 GPU 版本。",
  "privacy.traffic.text-recognition-model": "下载文字识别模型",
  "privacy.traffic.text-recognition-model.tip":
    "内置文字识别模型在第一次需要识别扫描页时下载一次。扫描件在本机识别，不会发送任何内容。",
  "privacy.traffic.title": "其他网络连接",
  "privacy.traffic.transcription-model": "下载语音模型",
  "privacy.traffic.transcription-model.tip":
    "会议的语音模型、写出实时文字的流式模型，以及区分说话人的模型，只在第一次录制或转写会议时下载一次。如果语音模型之前已经下载，流式模型会在之后某次会议开始时下载。你说的内容不会发送出去。",
  "privacy.traffic.update-check": "检查更新",
  "privacy.traffic.update-check.tip":
    "启动时向 GitHub Releases 查询新版本，请求含你的版本和操作系统。",
  "privacy.traffic.update-check.toggle": "自动检查更新",
  "privacy.traffic.usage-data": "使用数据",
  "privacy.traffic.usage-data.tip":
    "匿名事件，仅在开启时发送：用了哪些功能、在哪里卡住，并带上随机的安装 ID。绝不包括你的文档、文档名、问题、回答或输入内容。",
  "privacy.usageData.details": "所有事件和字段",
  "privacy.usageData.localMode": "已关闭：已开启“所有内容都留在这台电脑上”。",
  "privacy.usageData.resetDone": "已重置：之后的事件会带上新的 ID。",
  "privacy.usageData.resetId": "重置安装 ID",
  "privacy.usageData.tester": "测试版默认开启，这是你加入内测时同意的。你可以随时关闭。",
} satisfies Record<keyof typeof english, string>;
