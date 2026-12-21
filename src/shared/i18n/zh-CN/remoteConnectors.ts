import type { messages as english } from "../en/remoteConnectors";

export const messages = {
  "remoteConnectors.answer.signInRequired": "未使用：{connector} 需要登录 · 设置 › 连接器",
  "remoteConnectors.storage.tryAgain": "重试",
} satisfies Record<keyof typeof english, string>;
