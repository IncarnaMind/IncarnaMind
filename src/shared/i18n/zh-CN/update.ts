import type { messages as english } from "../en/update";

export const messages = {
  "update.available.confirm": "下载",
  "update.available.detail": "当前安装的 IncarnaMind 无法自动更新，请用下载的新版本替换它。",

  "update.available.message": "IncarnaMind {version} 已发布",
  "update.failed.detail": "关闭此提示后，IncarnaMind 会重新打开。之后可以再安装更新。",
  "update.failed.reopen": "重新打开 IncarnaMind",
  "update.failed.title": "未能安装更新",
  "update.later": "稍后",
  "update.pending.detail": "下次退出 IncarnaMind 时将完成更新。",
  "update.pending.dismiss": "知道了",
  "update.ready.confirm": "立即重启",
  "update.ready.detail": "将在下次退出 IncarnaMind 时自动安装。也可以立即重启，马上完成安装。",
  "update.ready.message": "IncarnaMind {version} 已准备好安装",
} satisfies Record<keyof typeof english, string>;
