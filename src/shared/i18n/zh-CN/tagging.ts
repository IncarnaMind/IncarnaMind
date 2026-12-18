import type { messages as english } from "../en/tagging";

export const messages = {
  "tagging.automatic": "自动",
  "tagging.automatic.switch": "自动为新文档打标签并整理",
  "tagging.cost.estimate": "每 100 个文档{cost}",
  "tagging.decision.auto": "Tev1 和 Clef-Flash，按文档自动选择",
  "tagging.model": "打标签所用的模型",
  "tagging.problem.cut-short": "无法打标签：AI 模型的回复达到长度上限，已截断。",
  "tagging.problem.data-retention":
    "无法打标签：你的组织未开启这个 AI 模型所需的数据保留。请在设置中换一个模型。",
} satisfies Record<keyof typeof english, string>;
