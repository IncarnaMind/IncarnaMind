import type { messages as english } from "../en/scan";

export const messages = {
  "scan.images.allow": "允许发送页面图片",
  "scan.model.downloading": "正在下载文字识别模型：{downloaded} / {total} MB",
  "scan.model.failed": "无法下载文字识别模型：{reason}。扫描件暂时无法识别。",
  "scan.model.loadFailed": "文字识别模型无法在这台电脑上启动。",
} satisfies Record<keyof typeof english, string>;
