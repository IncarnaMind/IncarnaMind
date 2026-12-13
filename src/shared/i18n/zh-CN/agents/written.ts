import type { messages as english } from "../../en/agents/written";

export const messages = {
  "agents.written.left.one":
    "为免结果过长，还有 1 个需要查看的引用没有列出：请调用 check_citations，written 设为“{written}”、from 设为 {from}，或调用 read_mind（mindId 设为“{written}”）。",
  "agents.written.left.other":
    "为免结果过长，还有 {count} 个需要查看的引用没有列出：请调用 check_citations，written 设为“{written}”、from 设为 {from}，或调用 read_mind（mindId 设为“{written}”）。",
  "agents.written.leftCanvas.one":
    "为免结果过长，还有 1 个需要查看的引用没有列出：请调用 check_citations，written 设为“{written}”，from 设为 {from}。",
  "agents.written.leftCanvas.other":
    "为免结果过长，还有 {count} 个需要查看的引用没有列出：请调用 check_citations，written 设为“{written}”，from 设为 {from}。",
  "agents.written.leftDraft.one":
    "为免结果过长，还有 1 个未添加的引用没有列出：请用草稿文本调用 check_citations 查看。",
  "agents.written.leftDraft.other":
    "为免结果过长，还有 {count} 个未添加的引用没有列出：请用草稿文本调用 check_citations 查看。",
  "agents.written.nothingLeftCanvas":
    "这个页面里没有更多需要查看的引用：请调用 read_canvas 并把 canvasId 设为“{canvasId}”读取页面。",
  "agents.written.nothingLeftNote":
    "这篇笔记里没有更多需要查看的引用（未确认的行内引用不会保存在笔记中）：请调用 read_mind 并把 mindId 设为“{mindId}”读取笔记。",
  "agents.written.unattachedNote.one":
    "为免结果过长，还有 1 个未添加的引用没有列出（未保存在笔记中）：请调用 read_mind（mindId 设为“{mindId}”）查看已写入的内容，或用草稿文本调用 check_citations。",
  "agents.written.unattachedNote.other":
    "为免结果过长，还有 {count} 个未添加的引用没有列出（未保存在笔记中）：请调用 read_mind（mindId 设为“{mindId}”）查看已写入的内容，或用草稿文本调用 check_citations。",
} satisfies Record<keyof typeof english, string>;
