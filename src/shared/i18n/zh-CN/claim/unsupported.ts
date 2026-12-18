import type { messages as english } from "../../en/claim/unsupported";

export const messages = {
  "claim.unsupported.covers.one": "引用支持{covered}，但不支持{uncovered}的部分。",
  "claim.unsupported.covers.other": "引用支持{covered}，但不支持{uncovered}的部分。",
  "claim.unsupported.differs": "你的文档里是另一种说法：",
  "claim.unsupported.documentsCover": "你的文档支持{covered}，但不支持{uncovered}的部分。",
  "claim.unsupported.dontMention": "文档中没有提到：{parts}",
  "claim.unsupported.dontMention.separator": "、",
  "claim.unsupported.noReason": "核对没有给出原因",
  "claim.unsupported.notConfirmed": "有段落的说法可能与此不同，但核对未能确认。",
  "claim.unsupported.notFound": "未在“{scope}”中找到。",
  "claim.unsupported.notFound.more": "未在“{scope}”等 {total} 项中找到。",
  "claim.unsupported.ownWorkings": "只有你自己的工作文件这样写。",
  "claim.unsupported.signDiffers": "文档与本句对这一数字是正数还是负数的说法不一致。",
  "claim.unsupported.unit": "文档写的是{amount}，不是{figure}。",
  "claim.unsupported.unitsDiffer": "引文对这一数字给出了不同的币种、单位或量级。",
  "claim.unsupported.unitsNotGiven": "引文未注明这一数字的币种、单位或量级。",
} satisfies Record<keyof typeof english, string>;
