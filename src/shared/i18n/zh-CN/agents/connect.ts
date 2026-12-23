import type { messages as english } from "../../en/agents/connect";

export const messages = {
  "agents.connect.allUnfiled":
    "你的文档还没有放进文件夹，这里就是全部文档。想只分享一部分，先把它们放进一个文件夹。",
  "agents.connect.allow": "允许并连接",
  "agents.connect.anyway": "仍然连接",
  "agents.connect.background": "核对会在后台运行{agent}，用你的 Claude 订阅或 API 密钥。",
  "agents.connect.background.askCheck": "需要核对时，可以直接在笔记的对话里让{agent}做。",
  "agents.connect.background.askCheck.many": "需要核对时，可以直接在笔记的对话里让 {agents} 做。",
  "agents.connect.background.codex": "核对在后台运行你的 Codex，用你的 ChatGPT 订阅或 API 密钥。",
  "agents.connect.background.codex.details":
    "只在没设置 AI 模型时这样运行：不打开窗口，也不新增对话。它只能使用 IncarnaMind，做其他事会被 IncarnaMind 停下。",
  "agents.connect.background.details":
    "只在没设置 AI 模型时这样运行：不打开窗口，也不新增对话，核对只通过 IncarnaMind 工作。",
  "agents.connect.background.managedSettings":
    "这台电脑上的设置使 {agent} 只能用于笔记对话，请在笔记的对话里让它核对。",
  "agents.connect.background.qwen":
    "需要核对时，可以直接在笔记的对话里让 Qwen Code 做；后台核对仅在已验证版本且有 API 密钥时可用。",
  "agents.connect.backup": "它会把该文件现在的样子保留一份在 {path}，直到你断开连接。",
  "agents.connect.body":
    "它可以读取你共享的文件夹及其中的文件夹，以及其中的笔记、会议和页面，包括每场会议的转写稿及其中的发言人名字；选了“不在文件夹中”时，还能读取它自己写在那里的笔记和页面。“全部文档和笔记”指每个文件夹（包括你以后新建的）和不在文件夹中的内容（包括你在那里的笔记），但不包括示例：你在某个示例里向它提问，或在那里用它核对后，它才会读取那个示例的笔记（包括你在里面写的内容）和示例自带的文档；IncarnaMind 保留这次请求多久，它就能读多久。只在本文件夹内工作的文件夹从不在其中，只能单独共享。列出时会发送每个文件夹的名称、内部 ID 和它在其中的位置、其中每个文档的名称、类型和内部 ID、每篇笔记的名称、内部 ID 和最后修改时间（会议笔记还有会议开始的时间），以及每个页面的标题、内部 ID、版本号和最后修改时间；读取页面时会发送页面的 HTML，以及其中文件的名称、类型和大小。IncarnaMind 还可以在这台电脑上为它运行代码：对这些文件夹中的表格或 CSV 文件运行时，发送代码给出的结果；对它可读取内容的名称、类型和文件夹运行时，只发送算出的数字。你提的问题以及它列出和读取的内容都会发送给{agent}使用的 AI 模型，适用该服务的条款；某些套餐可能会用这些内容训练模型。",
  "agents.connect.cancel": "取消",
  "agents.connect.codexInstructions":
    "这样运行时，Codex 也会读取你自己的说明文件，即 Codex 文件夹里的 AGENTS.md（如有 AGENTS.override.md，则改读它）。",
  "agents.connect.details": "详情",
  "agents.connect.fileChange": "IncarnaMind 会在 {path} 中添加以下内容：",
  "agents.connect.folders": "它可以读取的内容",
  "agents.connect.getApp": "获取应用",
  "agents.connect.name": "名称",
  "agents.connect.namePlaceholder": "我的智能体",
  "agents.connect.noneYet": "还没有文档：之后添加且不在文件夹中的文档，它都能读取。",
  "agents.connect.noteRun": "在笔记里提问时，{agent}会在这台电脑上按自己的设置和工具运行。",
  "agents.connect.noteRun.many": "在笔记里提问时，{agents} 会在这台电脑上按各自的设置和工具运行。",
  "agents.connect.outsideOnly": "这仅在 IncarnaMind 外部连接{agent}，不会在笔记中开启。",
  "agents.connect.outsideOnly.many": "这仅在 IncarnaMind 外部连接 {agents}，不会在笔记中开启。",
  "agents.connect.opencodeServers":
    "未在 OpenCode 中设置 AI 模型时，你发送的内容和它读取的内容会发往 OpenCode 自己的服务器（opencode.ai）。",
  "agents.connect.pickOne": "至少选择一个文件夹。",
  "agents.connect.reads": "你提的问题和它读取的内容会发给{agent}使用的 AI 模型。",
  "agents.connect.reads.all":
    "{agent}可以读取你的全部文档和笔记。你提的问题和它读取的内容会发给{agent}使用的 AI 模型。",
  "agents.connect.reads.all.write":
    "{agent}可以读取你的全部文档和笔记，也可以新建笔记和提出修改。你提的问题和它读取的内容会发给{agent}使用的 AI 模型。",
  "agents.connect.reads.later": "也包括你以后添加的文档和笔记。",
  "agents.connect.reads.scoped":
    "{agent}可以读取你共享的文件夹。你提的问题和它读取的内容会发给{agent}使用的 AI 模型。",
  "agents.connect.reads.scoped.write":
    "{agent}可以读取你共享的文件夹，也可以新建笔记和提出修改。你提的问题和它读取的内容会发给{agent}使用的 AI 模型。",
  "agents.connect.reads.walled":
    "你提的问题和它读取的内容会发给{agent}使用的 AI 模型。只在本文件夹内工作的文件夹只能单独共享。",
  "agents.connect.showChange": "显示添加的内容",
  "agents.connect.skill": "还会在 {path} 添加一个简短的技能。",
  "agents.connect.title": "允许{agent}读取你的文档？",
} satisfies Record<keyof typeof english, string>;
