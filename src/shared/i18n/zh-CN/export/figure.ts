import type { messages as english } from "../../en/export/figure";

export const messages = {
  "export.figure.analysis": "由数据分析“{title}”计算得出：{figure}。",
  "export.figure.calculated": "计算得出：{formula} = {figure}。",
  "export.figure.cluster": "据{cluster}计算",
  "export.figure.cluster.note": "据{cluster}计算",
  "export.figure.inputs": "{inputs}：{source}。",
  "export.figure.unavailable": "“{figure}”保存的输入暂不可用，IncarnaMind 按数值写出。",
  "export.figure.whatIf":
    "按工作簿中的公式计算得出（{cell} = {formula}），其中{changes}：{figure}。",
  "export.figure.whatIfChange": "“{input}”改为 {value}",
  "export.figure.workbook": "按工作簿中的公式计算得出（{cell} = {formula}）：{figure}。",
} satisfies Record<keyof typeof english, string>;
