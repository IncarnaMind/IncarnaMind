import type { messages as english } from "../../en/claim/why";

export const messages = {
  "claim.why.contradicted": "与文档矛盾",
  "claim.why.differsFromAnalysis": "与数据分析不符",
  "claim.why.doesntAddUp": "合计对不上",
  "claim.why.needs-recheck": "需重新核对",
  "claim.why.notFound": "未找到",
  "claim.why.overstated": "夸大",
  "claim.why.partly-supported": "部分有依据",
  "claim.why.quoteNotFound": "未找到引文",
  "claim.why.unitsMayDiffer": "单位可能不同",
  "claim.why.unsupported": "无依据",
} satisfies Record<keyof typeof english, string>;
