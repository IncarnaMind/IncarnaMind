import type { messages as english } from "../en/embedding";

export const messages = {
  "embedding.model.downloading": "正在下载搜索模型：{downloaded} / {total} MB",
  "embedding.model.failed": "搜索模型下载失败：{reason}。",
  "embedding.model.failure.integrity": "下载的文件已损坏",
  "embedding.model.failure.network": "请检查网络连接",
  "embedding.model.failure.storage": "无法保存到数据文件夹",
  "embedding.model.loadFailed": "搜索模型无法在这台电脑上启动。",
  "embedding.model.note": "只需下载一次。文档在这台电脑上搜索，不会发送你的任何内容。",
  "embedding.status.embedding": "正在嵌入… {percent}%",
  "embedding.status.waiting": "等待模型",
} satisfies Record<keyof typeof english, string>;
