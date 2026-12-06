import type { messages as english } from "../../en/claim/calculated";

export const messages = {
  "claim.calculated.inputs": "计算所用的数字",
  "claim.calculated.negative": "按负数计算",
  "claim.calculated.stated": "这句话写的是 {stated}。",
  "claim.calculated.stated.at least": "这句话写的是不低于 {stated}。",
  "claim.calculated.stated.at most": "这句话写的是不超过 {stated}。",
  "claim.calculated.title": "根据你的文档计算得出",
} satisfies Record<keyof typeof english, string>;
