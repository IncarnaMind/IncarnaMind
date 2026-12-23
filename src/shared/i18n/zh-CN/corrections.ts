import type { messages as english } from "../en/corrections";

export const messages = {
  "corrections.copied": "复制的更正{tells}",
  "corrections.copy": "复制更正",
  "corrections.notFound": "未在核对的文档中找到",
  "corrections.now": "原文：{sentence}",
  "corrections.part": "{result}（“{part}”）",
  "corrections.place.cell": "工作表“{sheet}”，{cell} 单元格",
  "corrections.place.heading": "“{heading}”部分",
  "corrections.place.page": "第 {page} 页",
  "corrections.place.sheet": "工作表“{sheet}”",
  "corrections.place.slide": "第 {slide} 张幻灯片",
  "corrections.replace": "改为：“{old}”改成“{new}”",
  "corrections.says": "{result}：{says}",
  "corrections.source": "来源：{source}",
  "corrections.takeOut": "改为：删去“{old}”",
  "corrections.title": "更正：{name}",
  "corrections.write": "改为：{sentence}",
} satisfies Record<keyof typeof english, string>;
