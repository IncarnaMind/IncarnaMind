import type { messages as english } from "../../en/agents/analysis";

export const messages = {
  "agents.analysis.clipped": "该消息的最后 {count} 个字符放不下：请减少代码输出。",
  "agents.analysis.left":
    "这不是完整报告：共 {total} 个字符，还剩 {count} 个。请调用 run_analysis，runId 设为“{runId}”，offset 设为 {offset} 接着读，或减少代码输出。",
  "agents.analysis.runNotFound": "在共享文件夹内找不到这个编号的分析记录，请重新运行分析。",
} satisfies Record<keyof typeof english, string>;
