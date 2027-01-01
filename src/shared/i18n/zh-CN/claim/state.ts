import type { messages as english } from "../../en/claim/state";

export const messages = {
  "claim.state.checking": "正在核对…",
  "claim.state.contradicted": "需要留意：与文档矛盾",
  "claim.state.doesntAddUp": "需要留意：计算有误",
  "claim.state.likely.contradicted": "可能与文档矛盾",
  "claim.state.likely.supported": "可能有依据",
  "claim.state.needs-recheck": "需要留意：需重新核对",
  "claim.state.not-checked": "未核对",
  "claim.state.notFound": "需要留意：未找到",
  "claim.state.notYetCited": "有依据，尚未引用",
  "claim.state.overstated": "需要留意：夸大",
  "claim.state.own-view": "作者的判断",
  "claim.state.partly-supported": "需要留意：部分有依据",
  "claim.state.recordCite": "需要留意：记录引用",
  "claim.state.supported": "有依据",
  "claim.state.unitsMayDiffer": "需要留意：单位可能不同",
  "claim.state.unsupported": "需要留意：无依据",
  "claim.state.workedOut": "有依据 · 推算得出",
  "claim.state.works-out": "计算无误",
} satisfies Record<keyof typeof english, string>;
