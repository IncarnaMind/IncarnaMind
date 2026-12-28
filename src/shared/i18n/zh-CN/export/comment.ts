import type { messages as english } from "../../en/export/comment";

export const messages = {
  "export.comment.aiText": "由 IncarnaMind 生成",
  "export.comment.contradicted": "与核对的文档矛盾（{source}）",
  "export.comment.notFound": "未找到引文：“{quote}”（{source}）",
  "export.comment.notFound.noQuote": "未找到引文（{source}）",
  "export.comment.recordCite.candidates": "可选文档：{candidates}",
  "export.comment.recordCite.nearby": "附近段落建议：{source}\n{passage}",
  "export.comment.recordCite.passage": "段落：{passage}",
  "export.comment.recordCite.result": "{raw}：{outcome}",
  "export.comment.sentence.citedCaseUnchecked": "所引判决尚未核对：不在文档中。",
  "export.comment.sentence.contradicted": "与文档矛盾：{says}",
  "export.comment.sentence.contradicted.plain": "与文档矛盾。",
  "export.comment.sentence.contradicted.worked":
    "与文档矛盾：根据文档算出 {shown}，句子里写的是 {stated}。",
  "export.comment.sentence.contradicted.worked.at least":
    "与文档矛盾：根据文档算出 {shown}，句子里写的是不低于 {stated}。",
  "export.comment.sentence.contradicted.worked.at most":
    "与文档矛盾：根据文档算出 {shown}，句子里写的是不超过 {stated}。",
  "export.comment.sentence.documentsCover": "核对的文档支持{covered}，但不支持{uncovered}的部分。",
  "export.comment.sentence.needs-recheck.context": "需重新核对：核对之后，它周围的上下文改过了。",
  "export.comment.sentence.needs-recheck.document-not-cited":
    "需重新核对：核对时用到的文档不再作为引用来源。",
  "export.comment.sentence.needs-recheck.document-removed": "需重新核对：核对时用到的文档已删除。",
  "export.comment.sentence.needs-recheck.edited": "需重新核对：核对后已修改。",
  "export.comment.sentence.needs-recheck.figures":
    "需重新核对：核对它时，其中的数字尚未逐个对照各自的来源。",
  "export.comment.sentence.needs-recheck.library": "需重新核对：核对之后，文档有了变动。",
  "export.comment.sentence.needs-recheck.linked-page": "需重新核对：它链接的网页是核对之后新增的。",
  "export.comment.sentence.needs-recheck.new-version": "需重新核对：核对时用到的文档有了新版本。",
  "export.comment.sentence.needs-recheck.reach":
    "需重新核对：它依据的文档不在 AI 能读取的文件夹里。",
  "export.comment.sentence.needs-recheck.referent":
    "需重新核对：其中 Id. 或 supra 所指的记录引用已改动。",
  "export.comment.sentence.needs-recheck.scope":
    "需重新核对：这篇笔记已移到别的文件夹，而这条结果依赖整个文件夹的内容。",
  "export.comment.sentence.needs-recheck.search-scope": "需重新核对：这篇笔记的搜索范围已更改。",
  "export.comment.sentence.notFound": "未在核对的文档中找到。",
  "export.comment.sentence.inNote": "本条脚注：“{sentence}”",
  "export.comment.sentence.inEndnote": "本条尾注：“{sentence}”",
  "export.comment.sentence.ownWorkings": "无依据：只有作者自己的工作文件这样写。",
  "export.comment.sentence.placed": "{said}（{source}）。",
  "export.comment.sentence.quoted": "{said}（“{quote}”，{source}）。",
  "export.comment.sentence.unsupported.citation":
    "无依据：引用支持{covered}，但不支持{uncovered}的部分。",
  "export.comment.sentence.unsupported.citations":
    "无依据：引用支持{covered}，但不支持{uncovered}的部分。",
  "export.comment.sentence.unsupported.covers":
    "无依据：核对的文档支持{covered}，但不支持{uncovered}的部分（“{quote}”，{source}）。",
  "export.comment.sentence.unsupported.differs":
    "无依据：核对的文档里是另一种说法（“{quote}”，{source}）。",
  "export.comment.sentence.unsupported.notConfirmed":
    "无依据：有段落的说法可能与此不同，但核对未能确认。",
  "export.comment.sentence.unsupported.notConfirmed.reason":
    "无依据：有段落的说法可能与此不同，但核对未能确认。{reason}",
  "export.comment.sentence.unsupported.plain": "无依据。",
  "export.comment.sentence.unsupported.reason": "无依据：{reason}",
  "export.comment.sentence.verdict": "{verdict}：{reason}",
  "export.comment.unsupported": "核对的文档中无依据（{source}）",
} satisfies Record<keyof typeof english, string>;
