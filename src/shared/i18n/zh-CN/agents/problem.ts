import type { messages as english } from "../../en/agents/problem";

export const messages = {
  "agents.problem.answer-failed": "IncarnaMind 无法回答：{message}",
  "agents.problem.busy": "IncarnaMind 正在写入 {paragraph}。写完后再试。",
  "agents.problem.callMarkup":
    "{argument} 里有调用本身的标记 {markup}，不是笔记的文字：没有写入。请重新调用，每个参数各放在自己的字段里。",
  "agents.problem.changed": "智能体读取后，这篇笔记有了改动。重新读取，再提出修改。",
  "agents.problem.changedByAnotherAgent":
    "你读取这篇笔记后，另一个 AI 修改了它。用 named 重新读取，再做你的修改。",
  "agents.problem.changedByUser":
    "你读取这篇笔记后，用户修改了它。用 named 重新读取，再做你的修改。",
  "agents.problem.changedByYou":
    "你读取这篇笔记后，你自己的修改让它有了新版本。用 propose_changes 返回的 version，或用 named 重新读取笔记，再做这次修改。",
  "agents.problem.chat-consent":
    "IncarnaMind 的 AI 模型尚未获得允许。在 IncarnaMind 中提一个问题即可允许。",
  "agents.problem.chat-not-ready":
    "IncarnaMind 还没有可用的 AI 模型。在“设置 › AI”中设置一个，或改为搜索并引用。",
  "agents.problem.checkRun":
    "这次核对只能核对它自己的笔记，只能用 check_mind_yourself、search、read_passages、cite、run_analysis 和 report_check。",
  "agents.problem.checkRunPath":
    "这次核对只能引用共享给这个智能体的文件夹里的段落，不能按路径引用文件：请为每条引文填写 search 或 read_passages 给出的 passageId。",
  "agents.problem.checkTimedOut":
    "这次核对已达到 IncarnaMind 的时间上限，已停止。已经提交的结果依然有效，之后不再接收任何内容。",
  "agents.problem.checkUnshared":
    "这篇笔记或其核对所需的文档未共享给此智能体，这次核对已停止：这次调用没有写入任何内容，之前提交的结果依然有效。",
  "agents.problem.citeNotFound":
    "未引用：共享给此智能体的文件夹中没有段落“{passageId}”。请为每条引文填写 search 或 read_passages 给出的 passageId，原样填写。",
  "agents.problem.citeWithoutPassage":
    "没有引用任何内容：每条引文都要填写 search 或 read_passages 给出的 passageId，或在 path 中填写文件的完整路径。",
  "agents.problem.citedOutOfReach":
    "这一段引用的文档你已无法读取。用 named 重新读取笔记，再做你的修改。",
  "agents.problem.consent": "这个智能体已无权读取你的文档。在“设置 → 隐私”中重新允许它。",
  "agents.problem.conversationNoReadRequest":
    "这次对话已经包含用户的请求，这里不提供 read_request。",
  "agents.problem.documentChanged": "你开始读取后，“{document}”有了改动。请从开头重新读取。",
  "agents.problem.failed": "IncarnaMind 出了点问题。再试一次。",
  "agents.problem.files-clear-failed": "IncarnaMind 未能清除对话中的文档副本。",
  "agents.problem.hostedIndeterminate":
    "IncarnaMind 无法判断这个请求来自哪里，因此未运行。请稍后再试。如果反复出现，请重启这个程序。",
  "agents.problem.hostedStanding":
    "IncarnaMind 未运行此请求。它来自 IncarnaMind 正在运行的对话或核对，只能使用该对话或核对已有的 IncarnaMind 工具。请使用那些工具。如果是你自己打开这个程序的，请关闭它，等对话或核对结束后再重新打开。",
  "agents.problem.invalid": "IncarnaMind 无法读取这个请求。",
  "agents.problem.local-mode":
    "智能体已暂停：已开启“所有内容都留在这台电脑上”。要继续，请在“设置 → 隐私”中关闭。",
  "agents.problem.no-folders": "这个智能体还不能读取任何文档。在“设置 → AI”中为它选择文件夹。",
  "agents.problem.no-python":
    "这台电脑无法为 IncarnaMind 运行代码，因此不能使用 run_analysis。段落中有数字的，用 calculate 推算；只能靠代码推算的数字，判为 not found。",
  "agents.problem.noLongerShared":
    "这篇笔记已不再共享给此智能体，这个请求已停止，没有写入任何内容。",
  "agents.problem.not-found": "共享给此智能体的文件夹中没有这个段落、文档、笔记或引用。",
  "agents.problem.not-read": "这些文档尚未读取、无法读取或没有文字。",
  "agents.problem.off": "已关闭智能体连接。在“设置 → AI”中开启。",
  "agents.problem.outside-scope": "这个文件夹没有共享给此智能体。在“设置 → AI”中共享更多文件夹。",
  "agents.problem.passageChanged":
    "读取之后“{document}”的该段落有了改动。请带 cited: true 重新读取“{document}”。",
  "agents.problem.reachChanged":
    "等待期间，这个智能体能读取的内容有了变化，因此没有返回任何内容。请再调用一次。",
  "agents.problem.read-only":
    "这个智能体只能读取。要让它新建笔记、对笔记提出修改，在“设置 → AI”中允许。",
  "agents.problem.repeated": "这份核对结果因同一原因两次未能通过，核对已停止，不要再次发送。",
  "agents.problem.requestNoteDeleted":
    "这条请求涉及的内容已在 IncarnaMind 中删除，没有可继续处理的内容。请告诉用户；用户恢复后，可以再问一次。",
  "agents.problem.requestOutOfReach":
    "这条请求涉及的内容你现在无法读取。请告诉用户在“设置 → AI”中与你共享它所在的文件夹，然后再问一次。",
  "agents.problem.runNoPath":
    "这次运行中，IncarnaMind 只为 hand_over_file 按路径打开文件。请使用共享给这个智能体的文档和笔记。",
  "agents.problem.stopped": "用户已在 IncarnaMind 中停止这个请求，没有写入任何内容。",
  "agents.problem.too-many": "这个智能体在过去一小时内已新建 {max} 篇笔记，达到上限。稍后再试。",
  "agents.problem.unpaired": "这个智能体已断开连接。在“设置 → AI”中重新连接。",
  "agents.problem.versionOutOfDate":
    "这篇笔记现在已是更新的版本。用 named 重新读取，再做你的修改。",
  "agents.problem.waiting": "{paragraph} 已有修订待处理。先在 IncarnaMind 中接受或拒绝。",
  "agents.problem.wallShared": "“{folder}”只在本文件夹内工作，不能和其他文件夹共用一个智能体",
  "agents.problem.wrongNoteVersion":
    "这个 version 来自另一篇笔记。请先对这篇笔记带 named: true 调用 read_mind，再用返回的 version。",
} satisfies Record<keyof typeof english, string>;
