import type { messages as english } from "../en/cost";

export const messages = {
  "cost.and": "{first} 和 {second}",
  "cost.cap.amount": "每月上限",
  "cost.cap.currency": "币种",
  "cost.cap.interrupted": "有 {count} 次请求被中断，费用未知。",
  "cost.cap.interrupted.one": "有 1 次请求被中断，费用未知。",
  "cost.cap.nothing": "本月 API 密钥尚无花费。",
  "cost.cap.problem": "输入 0 到 {max} 之间的金额。当前上限仍为 {cap}。",
  "cost.cap.spent": "本月 API 密钥已花费：{spent}。",
  "cost.cap.spentOf": "本月 API 密钥已花费：{spent}，上限 {cap}。",
  "cost.cap.tip":
    "计入你的密钥在回答和写作、快速任务、读取图片、整理和标签以及会议转写上的花费。文档搜索和“最相关的排在前面”不计入。订阅按自身额度计算。",
  "cost.cap.title": "每月花费上限",
  "cost.cap.unpriced": "另有 {tokens} token 用于无价格信息的模型，未计入。",
  "cost.estimate.month": "本月已用{spent}，上限 {cap}",
  "cost.estimate.price": "约 {cost}",
  "cost.estimate.priceUpTo": "约 {cost}，最多 {most}",
  "cost.estimate.tokens": "{tokens} token",
  "cost.estimate.under": "不到 {amount}",
  "cost.estimate.upTo": "最多 {most}",
  "cost.provider.thisMonth": "本月已花{spent}",
  "cost.provider.unpriced": "本月：{tokens} token，价格未知",
  "cost.setAside": "进行中的任务预留{amount}",
  "cost.setAside.tip": "预留出来，避免进行中的任务超出你的月度上限",
  "cost.underCent": "不到 {amount}",
} satisfies Record<keyof typeof english, string>;
