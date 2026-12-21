import type { messages as english } from "../../en/agents/connectAll";

export const messages = {
  "agents.connectAll.allow": "允许并连接 {count} 个",
  "agents.connectAll.apps": "要连接的应用",
  "agents.connectAll.body":
    "它们可以读取你共享的文件夹及其中的文件夹，以及其中的笔记、会议和页面，包括每场会议的转写稿及其中的发言人名字；选了“不在文件夹中”时，还能读取它们自己写在那里的笔记和页面。“全部文档和笔记”指每个文件夹（包括你以后新建的）和不在文件夹中的内容（包括你在那里的笔记），但不包括示例：你在某个示例里向某个应用提问，或在那里用它核对后，它才会读取那个示例的笔记（包括你在里面写的内容）和示例自带的文档；IncarnaMind 保留这次请求多久，它就能读多久。只在本文件夹内工作的文件夹从不在其中，只能单独共享。列出时会发送每个文件夹的名称、内部 ID 和它在其中的位置、其中每个文档的名称、类型和内部 ID、每篇笔记的名称、内部 ID 和最后修改时间（会议笔记还有会议开始的时间），以及每个页面的标题、内部 ID、版本号和最后修改时间；读取页面时会发送页面的 HTML，以及其中文件的名称、类型和大小。IncarnaMind 还可以在这台电脑上为它们运行代码：对这些文件夹中的表格或 CSV 文件运行时，发送代码给出的结果；对它们可读取内容的名称、类型和文件夹运行时，只发送算出的数字。你提的问题以及每个应用列出和读取的内容都会发送给它所用的 AI 模型，适用该服务的条款；某些套餐可能会用这些内容训练模型。",
  "agents.connectAll.button": "全部连接（{count} 个）",
  "agents.connectAll.detail.bundle": "会打开 Claude；你在其中点击“安装”后才会修改其设置。",
  "agents.connectAll.detail.link": "会打开{agent}；你在其中点击“安装”后才会修改其设置。",
  "agents.connectAll.done": "完成",
  "agents.connectAll.eachOwn": "每个应用各有一个连接，可随时单独暂停或断开。",
  "agents.connectAll.failed": "{agent}没有连接：{reason}",
  "agents.connectAll.folders": "它们可以读取的内容",
  "agents.connectAll.openAgain": "再次打开{agent}",
  "agents.connectAll.pickApp": "请至少选择一个应用。",
  "agents.connectAll.propose": "允许它们新建和修改笔记",
  "agents.connectAll.proposeFolders": "允许它们在这些文件夹中新建和修改笔记",
  "agents.connectAll.reads": "你提的问题和每个应用读取的内容会发给各自使用的 AI 模型。",
  "agents.connectAll.reads.all":
    "{agents} 可以读取你的全部文档和笔记。你提的问题和它们读取的内容会发给各自使用的 AI 模型。",
  "agents.connectAll.reads.all.write":
    "{agents} 可以读取你的全部文档和笔记，也可以新建笔记和提出修改。你提的问题和它们读取的内容会发给各自使用的 AI 模型。",
  "agents.connectAll.reads.walled":
    "你提的问题和每个应用读取的内容会发给各自使用的 AI 模型。只在本文件夹内工作的文件夹只能单独共享。",
  "agents.connectAll.resultTitle": "AI 应用连接",
  "agents.connectAll.retry": "重试",
  "agents.connectAll.row": "这台电脑上的全部 {count} 个 AI 应用",
  "agents.connectAll.rowDetail": "{apps}。只选一次读取范围，每个应用各有一个连接。",
  "agents.connectAll.title": "允许你的 AI 应用读取你的文档？",
  "agents.connectAll.undone": "已取消连接{agent}。",
  "agents.connectAll.waitingPaste": "{agent}：粘贴后完成连接",
  "agents.connectAll.waitingPress": "{agent}：等你点击“安装”",
} satisfies Record<keyof typeof english, string>;
