import type { messages as english } from "../../en/agents/handOver";

export const messages = {
  "agents.handOver.inLibrary":
    "用户的资料库里已经有这个文件，而 IncarnaMind 每个文件只保留一份：修改后再提交。",
  "agents.handOver.kind":
    "IncarnaMind 接收演示文稿（.pptx）、工作簿（.xlsx）、Word 文件（.docx）或 PDF。",
  "agents.handOver.libraryCopy": "这个文件是资料库中已有文档或笔记的副本，无法作为新文件提交。",
  "agents.handOver.left.one":
    "为免结果过长，还有 1 项核对结果没有列出：调用 read_mind 并把 mindId 设为“{mindId}”可查看完整的核对笔记。",
  "agents.handOver.left.other":
    "为免结果过长，还有 {count} 项核对结果没有列出：调用 read_mind 并把 mindId 设为“{mindId}”可查看完整的核对笔记。",
  "agents.handOver.leftNoNote.one":
    "为免结果过长，还有 1 项核对结果没有列出：请在 IncarnaMind 中打开该文件的核对结果查看。",
  "agents.handOver.leftNoNote.other":
    "为免结果过长，还有 {count} 项核对结果没有列出：请在 IncarnaMind 中打开该文件的核对结果查看其余内容。",
  "agents.handOver.notChecked.consent-needed":
    "用户还没有允许把 IncarnaMind 的核对发送到其 AI 模型服务，所以没有核对。用户可以在它的笔记里核对。",
  "agents.handOver.notChecked.failed": "核对失败：{message}",
  "agents.handOver.notChecked.left":
    "这一版只核对了一部分：新写的和改过的内容还没有核对，不要告诉用户文件没有问题。等用户在 IncarnaMind 里点“核对”；如果用户让你核对，现在就核对：用它的 mindId 调用 check_mind_yourself，再用 report_check 交回结果。",
  "agents.handOver.notChecked.local-mode":
    "IncarnaMind 已开启“所有内容都留在这台电脑上”，所以没有核对。",
  "agents.handOver.notChecked.no-documents": "它所在的文件夹里没有可用来核对的文档。",
  "agents.handOver.notChecked.not-ready":
    "还没有核对：IncarnaMind 里没有设置 AI 模型。请你现在自己核对这个文件：用它的 mindId 调用 check_mind_yourself，取得要核对的内容，再用 report_check 交回结果。",
  "agents.handOver.notChecked.waits":
    "还没有核对：等用户在 IncarnaMind 里点“核对”。如果用户让你核对，现在就核对：用它的 mindId 调用 check_mind_yourself，再用 report_check 交回结果。",
  "agents.handOver.notFound": "这个文件所在的文件夹已不再与这个智能体共享。",
  "agents.handOver.notShared": "用户没有与这个智能体共享这个文件所在的文件夹，所以无法从那里提交。",
  "agents.handOver.outsideConversation":
    "从笔记的对话里，IncarnaMind 只接收这个对话自己文件夹（也就是你当前的文件夹）里的文件：请先把它保存或复制到那里，再从那里交给 IncarnaMind。",
  "agents.handOver.paused":
    "用户已在 IncarnaMind 中暂停这个文件所在的关联文件夹，恢复前不会读取其中的任何内容。恢复后，再提交一次。",
  "agents.handOver.tooLarge": "文件超过 {max} MB，这是 IncarnaMind 接收的上限。",
  "agents.handOver.tooMany": "这个智能体在过去一小时内已提交 {max} 个文件，已达上限。请稍后再试。",
  "agents.handOver.unavailable": "这个版本的 IncarnaMind 无法读取智能体给出的文件。",
  "agents.handOver.unread.no-text": "IncarnaMind 已保留文件，但其中没有可核对的内容。",
  "agents.handOver.unread.password-protected": "IncarnaMind 已保留文件，但无法读取：文件需要密码。",
  "agents.handOver.unread.range": "这个工作簿没有这个名字的工作表。",
  "agents.handOver.unread.too-many":
    "这个工作簿有 {typed} 个手动输入的数字，超过一次核对读取的 {most} 个：请提交一个更小的工作簿。",
  "agents.handOver.unread.too-many-items":
    "这个工作簿有 {typed} 项可核对的内容，超过一次核对读取的 {most} 项：请提交一个更小的工作簿。",
  "agents.handOver.unread.unreadable": "IncarnaMind 已保留文件，但无法读取：文件可能已损坏。",
  "agents.handOver.unread.word": "IncarnaMind 已保留文件，但无法作为 Word 文件读取。",
  "agents.handOver.unreadable":
    "IncarnaMind 只读取你给出的路径上的文件，但那里没有能读取的文件：请给出文件本身的完整路径，不要给文件夹或链接。",
  "agents.handOver.untitled": "未命名文件",
  "agents.handOver.where.cell": "工作表“{sheet}”的 {cell} 单元格",
  "agents.handOver.where.page": "第 {n} 页",
  "agents.handOver.where.sheet": "工作表“{sheet}”",
  "agents.handOver.where.slide": "第 {n} 张幻灯片",
  "agents.handOver.word.askLinked":
    "保存位置在关联文件夹“{folder}”中，而用户还没有允许在那里添加新文件。请用户在 IncarnaMind 的设置 › 通用中允许在那里添加新文件，然后再保存一次。",
  "agents.handOver.word.askLocation":
    "不先问用户，IncarnaMind 就无法把它保存到新文件的位置。请用户在 IncarnaMind 的设置 › 通用中选择一个保存位置，然后再保存一次。",
  "agents.handOver.word.deleted":
    "这篇笔记引用了一个已不在用户资料库中的文档，因此 IncarnaMind 不会替你把它写成 Word 文件。请用户从笔记中删掉这条引用，或者自己把这篇笔记导出为 Word。",
  "agents.handOver.word.libraryFacts":
    "这篇笔记引用了关于用户资料库的事实，你无法读取这些内容，因此 IncarnaMind 不会替你把它写成 Word 文件。请用户自己把这篇笔记导出为 Word。",
  "agents.handOver.word.unshared":
    "这篇笔记引用了一个没有与你共享的文件夹中的文档，因此 IncarnaMind 不会替你把它写成 Word 文件。请用户把那个文件夹共享给你，或者自己把这篇笔记导出为 Word。",
  "agents.handOver.word.which": "只给其中一个：笔记的 mindId，或你的文字 markdown。",
} satisfies Record<keyof typeof english, string>;
