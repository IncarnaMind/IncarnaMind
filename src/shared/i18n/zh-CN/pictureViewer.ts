import type { messages as english } from "../en/pictureViewer";

export const messages = {
  "pictureViewer.close": "关闭",
  "pictureViewer.copy": "复制",
  "pictureViewer.count": "{at} / {total}",
  "pictureViewer.documentSource": "{document} · {place}",
  "pictureViewer.fileName.fallback": "图片",
  "pictureViewer.fileName.picture": "图片 {number}",
  "pictureViewer.fileName.plot": "图 {number}",
  "pictureViewer.picture": "图片",
  "pictureViewer.pictureInNote": "本笔记中的第 {number} 张图",
  "pictureViewer.plotInAnswer": "本回答中的第 {number} 张图",
  "pictureViewer.save": "保存图片…",
  "pictureViewer.saveTitle": "保存图片",
  "pictureViewer.saved": "已保存图片",
} satisfies Record<keyof typeof english, string>;
