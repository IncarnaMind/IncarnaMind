import type { messages as english } from "../en/share";

export const messages = {
  "share.card.chart": "图表来源：{source}",
  "share.card.checked": "截至 {date}",
  "share.card.close": "关闭",
  "share.card.label": "引用 {number}：{source}",
  "share.card.missing": "分享时来源文档无法访问",
  "share.card.page": "第 {range} 页",
  "share.card.pagePicture": "原页面上引文所在部分的截图。此文件不含整个文档。",
  "share.card.pages": "第 {range} 页",
  "share.card.part": "文件中只包含文档的这一部分。",
  "share.card.pictureAlt": "{source}的截图",
  "share.card.row": "第 {row} 行",
  "share.card.slidePicture": "这张幻灯片的截图。此文件不含整个文档。",
  "share.card.swipe": "向下轻扫或轻点外部即可关闭。",
  "share.card.unchecked": "分享时尚未核对",
  "share.card.unsupported": "核对的文档中无依据",
  "share.page.about": "每处引用的卡片都会显示引文、所在位置和核对结果。",
  "share.page.checkedLine": "引用已由 IncarnaMind 核对",
  "share.page.found.all": "{date}对照原页面核对，所有引文都已找到。",
  "share.page.found.none.one": "{date}对照原页面核对：未找到这处引文，原因见它的卡片。",
  "share.page.found.none.other":
    "{date}对照原页面核对：{total} 处引文都未找到，原因见各处引用的卡片。",
  "share.page.found.some":
    "{date}对照原页面核对：{total} 处引文中找到 {found} 处，其余引用的卡片里写明了原因。",
  "share.page.made": "由 IncarnaMind 制作",
  "share.page.notes": "注释",
  "share.page.shared": "分享自 IncarnaMind · {date}",
} satisfies Record<keyof typeof english, string>;
