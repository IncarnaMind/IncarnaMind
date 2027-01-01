import type { messages as english } from "../../en/claim/recheck";

export const messages = {
  "claim.recheck.context": "核对之后，它周围的上下文改过了。",
  "claim.recheck.document-not-cited": "核对时用到的文档不再作为引用来源。",
  "claim.recheck.document-removed": "核对时用到的文档已删除。",
  "claim.recheck.edited": "核对之后，这句话改过了。",
  "claim.recheck.figures": "核对它时，其中的数字尚未逐个对照各自的来源。",
  "claim.recheck.library": "核对之后，资料库有了变动。",
  "claim.recheck.linked-page": "它链接的网页是核对之后新增的。",
  "claim.recheck.new-version": "核对时用到的文档有了新版本。",
  "claim.recheck.reach": "它依据的文档不在你的 AI 能读取的文件夹里。",
  "claim.recheck.referent": "其中 Id. 或 supra 所指的记录引用已改动。",
  "claim.recheck.scope": "这篇笔记已移到别的文件夹，而这条结果依赖整个文件夹的内容。",
  "claim.recheck.search-scope": "这篇笔记的搜索范围已更改。",
} satisfies Record<keyof typeof english, string>;
