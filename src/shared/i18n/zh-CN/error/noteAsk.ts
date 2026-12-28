import type { messages as english } from "../../en/error/noteAsk";

export const messages = {
  "error.noteAsk.documentNotShared": "这个文档现在未共享给 {agent}，没有发送任何内容。",
  "error.noteAsk.quoteUnverifiable": "无法再核对这条请求，请从原句重新发起。",
  "error.noteAsk.heldEditing": "这条消息正在另一个窗口中编辑。在那里保存或取消后再发送。",
  "error.noteAsk.heldNotSaved": "IncarnaMind 无法保存你的修改。点“保存”再试一次。",
  "error.noteAsk.heldNotSent": "IncarnaMind 无法发送这条消息。点“立即发送”再试一次。",
  "error.noteAsk.notDiscarded": "IncarnaMind 无法舍弃这条消息。请再试一次。",
  "error.noteAsk.fixAllTooMuchForProgram":
    "内容太多，{agent} 一次请求放不下。先修改一部分句子，再改其余的。",
  "error.noteAsk.tooLong": "一次请求最多 {max} 个字符。缩短后再发送一次。",
  "error.noteAsk.tooMuchForProgram": "内容太多，{agent} 一次请求放不下。精简后再发送一次。",
  "error.noteAsk.typedInProposal": "你在这条建议里输入了文字。请先接受或拒绝它。",
} satisfies Record<keyof typeof english, string>;
