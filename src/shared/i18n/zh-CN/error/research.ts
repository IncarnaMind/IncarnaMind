import type { messages as english } from "../../en/error/research";

export const messages = {
  "error.research.change": "对计划的修改不能超过 {max} 个字符。",
  "error.research.model": "选择一个模型来研究。",
  "error.research.notFound": "这个研究任务不存在。",
  "error.research.plan": "研究需要主题和计划。",
  "error.research.plan.noSteps": "模型没有给出步骤。",
  "error.research.plan.thoughtOnly":
    "模型把回复全用在了思考上，没有给出步骤。你可以自己写步骤，或换一个模型。",
  "error.research.sources": "研究需要网络、资料库或两者。",
  "error.research.step": "计划的每一步不能超过 {max} 个字符。",
  "error.research.steps": "计划应有 1 到 {max} 步。",
  "error.research.target": "研究要写进一篇笔记，或新建一篇。",
  "error.research.topic": "研究主题不能超过 {max} 个字符。",
} satisfies Record<keyof typeof english, string>;
