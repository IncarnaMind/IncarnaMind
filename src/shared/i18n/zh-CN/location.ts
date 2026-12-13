import type { messages as english } from "../en/location";

export const messages = {
  "location.comment": "{author} 的批注",
  "location.comment.anonymous": "批注",
  "location.figure": "图 {number}",
  "location.lines.one": "第 {range} 行",
  "location.lines.other": "第 {range} 行",

  "location.page": "第 {range} 页",
  "location.page.withPdf.one": "{printed} · PDF 第 {range} 页",
  "location.page.withPdf.other": "{printed} · PDF 第 {range} 页",
  "location.pageLines.across": "第 {fromPage} 页第 {fromLine} 行至第 {toPage} 页第 {toLine} 行",
  "location.pages": "第 {range} 页",
  "location.paragraph": "第 {range} 段",
  "location.properties": "文件属性",
  "location.rows.one": "第 {range} 行",
  "location.rows.other": "第 {range} 行",

  "location.screen": "共享屏幕 {time}",
  "location.section": "§ {heading}",
  "location.section.comment": "{section}，{author} 的批注",
  "location.section.comment.anonymous": "{section}，批注",
  "location.section.figure": "{section}，图 {number}",
  "location.section.notes": "§ 注释",
  "location.section.paragraph.one": "{section}，第 {range} 段",
  "location.section.paragraph.other": "{section}，第 {range} 段",
  "location.section.start": "§ 开头",
  "location.sheetRows.one": "{sheet}，第 {range} 行",
  "location.sheetRows.other": "{sheet}，第 {range} 行",
  "location.slide.one": "第 {range} 张幻灯片",
  "location.slide.other": "第 {range} 张幻灯片",
  "location.time.speaker": "{speaker} · {time}",
} satisfies Record<keyof typeof english, string>;
