import type { messages as english } from "../../en/meetings/model";

export const messages = {
  "meetings.first.title": "录制你的第一场会议",
  "meetings.model.label": "语音模型",
  "meetings.model.keywords": "下载 语音模型 转写 离线 这台电脑 xiazai yuyin moxing zhuanxie",
  "meetings.model.download": "下载",
  "meetings.model.missing": "未下载 · {size}",
  "meetings.model.once": "语音模型只需下载一次 · {size}",
  "meetings.model.downloading": "正在下载 · {percent}%，共 {size}",
  "meetings.model.progress": "语音模型 · {percent}%，共 {size}",
  "meetings.model.ready": "已就绪",
  "meetings.model.readyNamed": "语音模型已就绪",
  "meetings.model.failed": "未能下载语音模型。",
  "meetings.model.loadFailed": "未能打开语音模型。",
  "meetings.model.readFailed": "未能查看语音模型。",
} satisfies Record<keyof typeof english, string>;
