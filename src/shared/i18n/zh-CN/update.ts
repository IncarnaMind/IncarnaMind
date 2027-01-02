import type { messages as english } from "../en/update";

export const messages = {
  "update.card.download": "下载",
  "update.card.hide": "隐藏这次更新",
  "update.card.out": "IncarnaMind {version} 已发布",
  "update.card.ready": "IncarnaMind {version} 已就绪",
  "update.card.restart": "重启",
  "update.failed.detail": "关闭此提示后，IncarnaMind 会重新打开。之后可以再安装更新。",
  "update.failed.download": "下载更新",
  "update.failed.reopen": "重新打开 IncarnaMind",
  "update.failed.title": "未能安装更新",
  "update.pending.detail": "下次退出 IncarnaMind 时将完成更新。",
  "update.pending.dismiss": "知道了",
} satisfies Record<keyof typeof english, string>;
