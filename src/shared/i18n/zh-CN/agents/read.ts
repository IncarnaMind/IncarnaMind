import type { messages as english } from "../../en/agents/read";

export const messages = {
  "agents.read.alone.other":
    "plan {plan} 读取的是其他文档：这是“{document}”{parts} 部分中的第 {part} 部分，按它自己的 plan {own}。请用这个 plan 继续读。",
  "agents.read.ambiguousName": "有 {count} 个可读文档同名。传入需要的文档 id：{candidates}。",
  "agents.read.examplesNotShared": "资料库里有自带的示例文档，但只在示例笔记内共享。",
  "agents.read.folderOrIds":
    "folderId 和 documentIds 都指定了要读的内容：请只用其中一个加 part 调用 read_passages。",
  "agents.read.gone": "本部分不含 {names}：统计各部分之后已被删除、移走或不再共享。",
  "agents.read.goneAsked":
    "统计这些部分之后已被删除或不再共享：{names}。请用不含它们的 documentIds、不带 plan 重新读取第 1 部分。",
  "agents.read.goneAskedAll":
    "统计这些部分之后已被删除或不再共享：{names}。请求读取的文档已全部不可用。",
  "agents.read.handles.with":
    "这个 plan 是带 cited 建立的，所以各部分都带 [:…] 标识。如不需要，请以 cited: false、不带 plan 重新读取第 1 部分，再用它给出的 plan 读取之后的每一部分。",
  "agents.read.handles.without":
    "这个 plan 是不带 cited 建立的，所以各部分不带 [:…] 标识。如需引用，请以 cited: true、不带 plan 重新读取第 1 部分，再用它给出的 plan 读取之后的每一部分。",
  "agents.read.left.one":
    "这不是整篇文档：其 {total} 个段落中还有最后 1 个未读，摘要或引文需要每个段落的全文，所以请先把 from 设为 next 接着读，再写关于它的内容。",
  "agents.read.left.other":
    "这不是整篇文档：其 {total} 个段落中还有 {count} 个未读，摘要或引文需要每个段落的全文，所以请先把 from 设为 next 接着读，再写关于它的内容。",
  "agents.read.leftOutOfCheck":
    "“{document}”不参与这次核对：它就是正在核对的文件，或它的副本、早先的草稿，或是 IncarnaMind 写出的文件。请读取另一份文档。",
  "agents.read.moreCandidates.one": "{candidates}，以及另外 1 个（调用 list_minds 查看）",
  "agents.read.moreCandidates.other": "{candidates}，以及另外 {count} 个（调用 list_minds 查看）",
  "agents.read.morePart.one":
    "本部分还有 {count} 篇文档放不下：请用 plan {plan} 调用 read_passages 读取{parts}。",
  "agents.read.morePart.other":
    "本部分还有 {count} 篇文档放不下：请用 plan {plan} 调用 read_passages 读取{parts}。",
  "agents.read.noSuchPart": "没有第 {part} 部分：这些文档共分 {parts} 部分。",
  "agents.read.notInPart": "plan {plan} 的第 {part} 部分没有“{document}”的内容：它在{parts}。",
  "agents.read.oneOrMany":
    "documentId 指定一篇文档，而 folderId 或 documentIds 还指定了其他文档：要读这一篇，用 documentId 加 part 调用 read_passages；要全部读取，用 folderId 或 documentIds 加 part 调用，不带 documentId。",
  "agents.read.partOfWhat":
    "part 是 folderId、documentIds 或 documentId 所指内容的一部分：请用其中一个加 part 调用 read_passages。",
  "agents.read.parts.one": "第 {from} 部分",
  "agents.read.parts.other": "第 {from} 至 {to} 部分",
  "agents.read.partsOrOne":
    "from 和 passageId 从某个段落起读一篇文档，part 读取分好的一部分：不要在一次调用里同时使用。请用 documentId 加 from 或 passageId 调用 read_passages，或用 folderId、documentIds 或 documentId 加 part 调用。",
  "agents.read.partsTooMuch":
    "这些文档内容太多，无法整篇读取：请用 phrases 搜索，或一次少读几个文档。",
  "agents.read.passageUnknown":
    "该文档中没有段落“{passageId}”。去掉 passageId 即可从头读取该文档，或使用 search 或 read_passages 返回的 passageId。",
  "agents.read.passageIdOrList":
    "读取单个段落请传 passageId，读取多个段落请传 passageIds，不要同时传入。",
  "agents.read.emptyPassageIds":
    "passageIds 中至少要包含一个由 search 或 read_passages 返回的 passageId。",
  "agents.read.passageIdsLeft.one":
    "还有 1 个请求的段落未放下：请单独用它的 passageId 调用 read_passages。",
  "agents.read.passageIdsLeft.other":
    "还有 {count} 个请求的段落未放下：请用其余 passageIds 再次调用 read_passages。",
  "agents.read.fromInvalid":
    "“{from}”不是 read_passages 返回的 next 位置标识。要从头读取文档，请只传 documentId、不要传 from；要继续读取后续部分，请把上一次调用返回的 next 传入 from；要查找某个章节或字句，请使用 search。",
  "agents.read.fromTooLong": "from 不能超过 {max} 个字符。",
  "agents.read.missingTarget":
    "请告诉 read_passages 要读取什么：传 documentId 读取整篇文档，传 passageId 或 passageIds 读取指定段落，传上一次调用返回的 next 作为 from 继续读取，或传 folderId、documentIds 搭配 part 分部读取。",
  "agents.read.selectedPassages.one":
    "已列出所选段落；用 documentId 调用 read_passages 可读取整篇文档。",
  "agents.read.selectedPassages.other":
    "已列出所选的 {count} 个段落；用 documentId 调用 read_passages 可读取整篇文档。",
  "agents.read.planGone":
    "这些文档的第 {part} 部分没有可用的 plan：未提供，或已不再保留。请不带 plan 重新读取第 1 部分，再用它给出的 plan 读取之后的每一部分。",
  "agents.read.reread":
    "这些文档在前面的部分读取之后、本部分之前有了改动：{names}。用 read_passages 并把 documentIds 设为 rereadIds，从第 1 部分起重新读取它们。",
  "agents.read.since.again":
    "请不带 plan 从第 1 部分起重新读取每一部分，第 1 部分会把它们都算进去。",
  "agents.read.since.line":
    "这些文档在统计各部分之后才读取完成，所以不在其中：{names}。用 read_passages 并把 documentIds 设为 sinceIds，从第 1 部分起读取它们。",
  "agents.read.since.many": "有 {count} 篇文档在统计各部分之后才读取完成，所以不在其中：{restart}",
  "agents.read.since.relist": "请再次调用 list_minds，然后读取它统计的每一部分。",
  "agents.read.state.end": "已读到文档末尾。",
  "agents.read.state.endAfter": "已读到文档末尾；前面的内容在{parts}。",
  "agents.read.state.endAfterBeyond":
    "已读到文档末尾；前面的内容在{parts}。如果有部分没读，请在回答中说明。",
  "agents.read.state.later":
    "这不是整篇文档：其余内容在 plan {plan} 的{parts}，请先读取，再写关于它的内容。",
  "agents.read.state.laterBeyond":
    "这不是整篇文档：后面的内容在 plan {plan} 的{parts}。如果有部分没读，请在回答中说明。",
  "agents.read.state.nextLater":
    "这不是整篇文档：从 next 接着读还有 {count} 个段落，其余内容在 plan {plan} 的{parts}，请都读完，再写关于它的内容。",
  "agents.read.state.nextLaterBeyond":
    "这不是整篇文档：从 next 接着读还有 {count} 个段落，后面的内容在 plan {plan} 的{parts}。如果有部分没读，请在回答中说明。",
  "agents.read.state.whole": "这是文档的全部内容。",
  "agents.read.unchecked":
    "这篇笔记中有 {count} 句还没有核对结果：要告诉用户这些句子对不对，先用 check_mind_yourself 核对，它会给出这些句子。",
  "agents.read.unchecked.one":
    "这篇笔记中有 1 句还没有核对结果：要告诉用户它对不对，先用 check_mind_yourself 核对，它会给出这一句。",
  "agents.read.unknownName": "没有与该名称完全一致的可读文档。可读文档：{candidates}。",
  "agents.read.unread": "未读取：“{document}”（{why}）。",
} satisfies Record<keyof typeof english, string>;
