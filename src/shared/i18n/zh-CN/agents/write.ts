import type { messages as english } from "../../en/agents/write";

export const messages = {
  "agents.write.checkNow":
    "笔记中有 {count} 句还没有核对结果，而用户开启了写入后立即核对：结束前现在就用 check_mind_yourself 核对这些句子，再用 report_check 交回结果。",
  "agents.write.checkNow.one":
    "笔记中有 1 句还没有核对结果，而用户开启了写入后立即核对：结束前现在就用 check_mind_yourself 核对这一句，再用 report_check 交回结果。",
  "agents.write.refusedLeft.one":
    "为免结果过长，还有 1 项未写入的内容没有列出：请在 IncarnaMind 中打开保存的文件查看每一项说明。",
  "agents.write.refusedLeft.other":
    "为免结果过长，还有 {count} 项未写入的内容没有列出：请在 IncarnaMind 中打开保存的文件查看每一项说明。",
  "agents.write.refusedLeftCanvas.one":
    "为免结果过长，还有 1 项未写入的内容没有列出：调用 read_canvas（canvasId 设为“{canvasId}”）可读取页面。",
  "agents.write.refusedLeftCanvas.other":
    "为免结果过长，还有 {count} 项未写入的内容没有列出：调用 read_canvas（canvasId 设为“{canvasId}”）可读取页面。",
  "agents.write.refusedLeftNote.one":
    "为免结果过长，还有 1 项未写入的内容没有列出：调用 read_mind（mindId 设为“{mindId}”）可在笔记中看到对应的说明行。",
  "agents.write.refusedLeftNote.other":
    "为免结果过长，还有 {count} 项未写入的内容没有列出：调用 read_mind（mindId 设为“{mindId}”）可在笔记中看到每一项的说明行。",
  "agents.write.uncitedLeft.one":
    "还有 1 句未附引用的句子没有列出：调用 read_mind（mindId 设为“{mindId}”）可读取笔记。",
  "agents.write.uncitedLeft.other":
    "还有 {count} 句未附引用的句子没有列出：调用 read_mind（mindId 设为“{mindId}”）可读取笔记。",
  "agents.write.unreadDocuments":
    "这次请求涉及的 {total} 个文档中，你目前只完整读了 {read} 个。在读完其余文档之前，不要说已涵盖全部 {total} 个文档；请写明哪些文档没有读到。",
  "agents.write.waits":
    "笔记中有 {count} 句还没有核对结果，等用户在 IncarnaMind 里点“核对”；如果用户让你核对这篇笔记，现在就用 check_mind_yourself 核对，它会给出这些句子。",
  "agents.write.waits.one":
    "笔记中有 1 句还没有核对结果，等用户在 IncarnaMind 里点“核对”；如果用户让你核对这篇笔记，现在就用 check_mind_yourself 核对，它会给出这一句。",
} satisfies Record<keyof typeof english, string>;
