import type { messages as english } from "../../en/claim/recordCites";

export const messages = {
  "claim.recordCites.choose": "选择文档",
  "claim.recordCites.chooseAction": "选择文档…",
  "claim.recordCites.chooseTitle": "为“{raw}”选择文档",
  "claim.recordCites.choosing": "正在核对所选文档…",
  "claim.recordCites.covered": "支持：{covered}；不支持：{uncovered}。",
  "claim.recordCites.covers": "支持：{covered}。",
  "claim.recordCites.current": "当前文档",
  "claim.recordCites.doesNotCover": "不支持：{uncovered}。",
  "claim.recordCites.label": "这句话中的记录引用",
  "claim.recordCites.nearby": "附近：{location}",
  "claim.recordCites.noMatch": "没有匹配“{query}”的文档。",
  "claim.recordCites.not-found": "未找到",
  "claim.recordCites.partly": "部分有依据",
  "claim.recordCites.search": "搜索文档",
} satisfies Record<keyof typeof english, string>;
