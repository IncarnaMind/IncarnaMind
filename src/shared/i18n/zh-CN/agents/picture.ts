import type { messages as english } from "../../en/agents/picture";

export const messages = {
  "agents.picture.notAdded": "未添加图片：{reason}。",
  "agents.picture.notAddedNamed": "未添加图片“{name}”：{reason}。",
  "agents.picture.refused.network":
    "笔记不会从网络加载内容：请给出这台电脑上的文件，或使用 data: URL",
  "agents.picture.refused.own-line": "图片要单独占一行",
  "agents.picture.refused.svg": "无法把这个 SVG 绘制成图片",
  "agents.picture.refused.too-large": "超过 {max} MB，笔记中的图片最多只能这么大",
  "agents.picture.refused.too-many": "一次调用最多添加 {max} 张图片",
  "agents.picture.refused.type": "不是 PNG、JPEG、GIF、WebP 或 SVG 图片",
  "agents.picture.refused.unreadable":
    "无法读取文件（只读取按完整路径给出的文件，不读取链接、文件夹或设备）",
  "agents.picture.refused.where": "请给出它在这台电脑上的完整路径，或使用 data: URL",
} satisfies Record<keyof typeof english, string>;
