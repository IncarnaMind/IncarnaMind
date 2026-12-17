import type { messages as english } from "../../en/export/chart";

export const messages = {
  "export.chart": "图表",
  "export.chart.calculated.one": "1 个数值由计算得出。",
  "export.chart.calculated.other": "{count} 个数值由计算得出。",
  "export.chart.cut": "仅绘制了前 {rows} 行（共 {total} 行）。",
  "export.chart.picture": "{kind}：{title}",
  "export.chart.sources": "数据来源：",
  "export.chart.sources.end": "。",
  "export.chart.sources.separator": "；",
  "export.chart.titled": "图表：{title}",
  "export.chart.uncited.one": "1 个数值没有引用。",
  "export.chart.uncited.other": "{count} 个数值没有引用。",
} satisfies Record<keyof typeof english, string>;
