import type { messages as english } from "../en/remoteConnectors";

export const messages = {
  "remoteConnectors.answer.signInRequired": "未使用：{connector} 需要登录 · 设置 › 连接器",
  "remoteConnectors.page.failure.body": "请关闭此标签页，然后在 IncarnaMind 中重试。",
  "remoteConnectors.page.failure.title": "未能登录 {name}",
  "remoteConnectors.page.success.body": "你可以关闭此标签页，返回 IncarnaMind。",
  "remoteConnectors.page.success.title": "已登录 {name}",
  "remoteConnectors.signIn.heldBack.details":
    "已开启“所有内容都留在这台电脑上”，而它的登录服务在另一台电脑上，所以不会续期或开始登录，它的工具也不会使用。关闭这项设置后，它会接着之前的状态继续使用。",
  "remoteConnectors.storage.tryAgain": "重试",
} satisfies Record<keyof typeof english, string>;
