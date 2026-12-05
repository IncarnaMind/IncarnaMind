import type { messages as english } from "../en/rerank";

export const messages = {
  "rerank.form.model": "模型（可选）",
  "rerank.kind.built-in": "在这台电脑上（内置模型）",
  "rerank.kind.cohere": "Cohere",
  "rerank.kind.voyage": "Voyage AI",
  "rerank.settings.body": "把最相关的段落排在前面",
  "rerank.settings.downloading": "正在下载：{downloaded} / {total} MB。",
  "rerank.settings.failed": "排序模型下载失败：{reason}。",
  "rerank.settings.keyMissing":
    "这台设备上没有 {service} 的密钥，不会调整搜索结果顺序。请重新输入。",
  "rerank.settings.loadFailed": "排序模型无法在这台电脑上启动。",
  "rerank.settings.notDownloaded": "有文档时下载一次（{total} MB）。",
  "rerank.settings.paused": "已暂停：已开启“所有内容都留在这台电脑上”。",
  "rerank.settings.retry": "重试",
  "rerank.settings.runsOn": "在这台电脑上 · {device}",
  "rerank.settings.sends": "每次搜索和找到的段落（每段都带着所属文档的名称）都会发送到 {service}。",
  "rerank.settings.sentTo": "发送到 {service}",

  "rerank.settings.title": "最相关的排在前面",
} satisfies Record<keyof typeof english, string>;
