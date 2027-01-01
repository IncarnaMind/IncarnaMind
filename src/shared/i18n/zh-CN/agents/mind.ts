import type { messages as english } from "../../en/agents/mind";

export const messages = {
  "agents.mind.afterUnknown":
    "列表中没有对应的分页游标：请先不带 after 调用 list_minds，再传入其提示中给出的游标。",
  "agents.mind.busy": "(正在写入)",
  "agents.mind.emptyRange": "这篇笔记是空的，没有可供从 {from} 开始读取的段落。",
  "agents.mind.fromOrOffset": "from 和 offset 不能同时传入，请只用其中一个。",
  "agents.mind.fromOutOfRange": "{from} 不在这篇笔记中：段落范围为 {first} 至 {last}。",
  "agents.mind.left":
    "这不是整篇笔记：其 {total} 个字符中还有 {count} 个未读。请把 offset 设为 {offset} 接着读。",
  "agents.mind.leftOut":
    "（这里是用户自己的一段，内容完整，只是没有给 AI 看，所以你看不到文字；请让它留在原处，不要说它是空的或占位内容）",
  "agents.mind.leftOutChosen":
    "（这里是用户自己的一段，内容完整，只是没有给 AI 看：你只能看到用户选中的这些文字，修改时也只会替换这些文字）",
  "agents.mind.leftOutMany":
    "（这里是用户自己的几段，内容完整，只是没有给 AI 看，所以你看不到文字；请让它们留在原处，不要说它们是空的或占位内容）",
  "agents.mind.leftNamed":
    "这不是整篇笔记：从 {from} 起还有 {count} 个字符（共 {total} 个）未读。请带 named: true，把 from 设为“{from}”接着读。",
  "agents.mind.leftNamedMid":
    "这不是整篇笔记：{paragraph} 内还有 {count} 个字符（共 {total} 个）未读。请带 named: true 并单独传入 offset {offset}（不要传 from 或 to）接着读。",
  "agents.mind.leftNamedMidTo":
    "未读完所选范围：{paragraph} 内还有 {count} 个字符未读。请带 named: true，传入 offset {offset} 和 to “{to}”（不要传 from）接着读。",
  "agents.mind.leftNamedOffset":
    "这不是整篇笔记：还有 {count} 个字符（共 {total} 个）未读。请带 named: true 并单独传入 offset {offset}（不要传 from 或 to）接着读。",
  "agents.mind.leftNamedTo":
    "未读完所选范围：请带 named: true，把 from 设为“{from}”、to 设为“{to}”接着读。",
  "agents.mind.listCantFit.one":
    "有 1 篇笔记即使缩短后也超出结果大小限制：请在 IncarnaMind 中打开，或用 read_mind 按 mindId 读取。",
  "agents.mind.listCantFit.other":
    "有 {count} 篇笔记即使缩短后也超出结果大小限制：请在 IncarnaMind 中查看，或用 read_mind 按 mindId 读取。",
  "agents.mind.listCanvasesCantFit.one":
    "有 1 个页面即使缩短后也超出结果大小限制：请在 IncarnaMind 中查看，或用 read_canvas 按 canvasId 读取。",
  "agents.mind.listCanvasesCantFit.other":
    "有 {count} 个页面即使缩短后也超出结果大小限制：请在 IncarnaMind 中查看，或用 read_canvas 按 canvasId 读取。",
  "agents.mind.listCanvasesLeft.one":
    "为免结果过长，还有 1 个页面没有列出：用 list_minds 并把 after 设为“{after}”即可列出。",
  "agents.mind.listCanvasesLeft.other":
    "为免结果过长，还有 {count} 个页面没有列出：用 list_minds 并把 after 设为“{after}”即可列出。",
  "agents.mind.listDocsEnd": "这个文件夹的文档已全部列出。",
  "agents.mind.listDocsLeft.one":
    "这个文件夹里还有 1 个文档：把它的 documentsAfter 作为 after 传入即可列出。",
  "agents.mind.listDocsLeft.other":
    "这个文件夹里还有 {count} 个文档：把它的 documentsAfter 作为 after 传入即可列出后面的文档。",
  "agents.mind.listDocsTrimmed":
    "部分文件夹中的文档多于这里列出的数量：把文件夹的 documentsAfter 作为 after 传入，即可列出后面的文档。用 search 加 phrases，或用 read_passages 加 folderId，可以读到全部文档。",
  "agents.mind.listFoldersLeft.one":
    "还有 1 个文件夹放不下：用 list_minds 并把 after 设为“{after}”即可列出。",
  "agents.mind.listFoldersLeft.other":
    "还有 {count} 个文件夹放不下：用 list_minds 并把 after 设为“{after}”即可列出。",
  "agents.mind.listFoldersNotesLeft.one":
    "还有 1 个文件夹（含 {minds} 篇笔记）放不下：用 list_minds 并把 after 设为“{after}”即可列出。",
  "agents.mind.listFoldersNotesLeft.other":
    "还有 {count} 个文件夹（含 {minds} 篇笔记）放不下：用 list_minds 并把 after 设为“{after}”即可列出。",
  "agents.mind.listLeft.one":
    "为免结果过长，还有 1 篇笔记没有列出：用 list_minds 并把 after 设为“{after}”即可列出。",
  "agents.mind.listLeft.other":
    "为免结果过长，还有 {count} 篇笔记没有列出：用 list_minds 并把 after 设为“{after}”即可列出。",
  "agents.mind.namedChoice": "named 必须是 true 或 false。",
  "agents.mind.offsetUsed":
    "offset {offset} 是字符位置，已从所在段落 {paragraph} 开始读取：带 named: true 时，请用 from 和 to 传入段落名称。",
  "agents.mind.offsetUsedEnd":
    "offset {offset} 已超出笔记末尾（最后一段为 {last}）：带 named: true 时，请用 from 和 to 传入段落名称。",
  "agents.mind.offsetUsedMid":
    "offset {offset} 位于 {paragraph} 段落中间，已从该位置开始读取（带 named: true 时，整段读取请用 from 和 to，长段落内续读可单独传入 offset）。",
  "agents.mind.outsideCitation": "未共享给此智能体的文件夹中的文档",
  "agents.mind.paragraphName":
    "{field} 必须是段落名称（如 ¶12）或一字不差且在笔记中唯一的 Markdown 标题。",
  "agents.mind.rangeNeedsNamed": "from 和 to 用来指定段落名称，请与 named: true 一起使用。",
  "agents.mind.rangeOrder":
    "from（{from}）在 to（{to}）之后：请把靠前的段落传入 from，靠后的段落传入 to。",
  "agents.mind.rows.one": "1 行",
  "agents.mind.rows.other": "{rows} 行",
  "agents.mind.table": "(表格，{rows})",
  "agents.mind.othersWrote": "(其他请求写的)",
  "agents.mind.usersChanged": "(用户改过)",
  "agents.mind.usersWrote": "(用户写的)",
  "agents.mind.waiting": "(修订待处理)",
  "agents.mind.waitingNotInText": "有一项修订待处理，未包含在这段文字中。",
  "agents.mind.yours": "✓",
  "agents.mind.yoursRemoved": "✗",
} satisfies Record<keyof typeof english, string>;
