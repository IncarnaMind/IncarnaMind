import type { messages as english } from "../en/claudeAccount";

export const messages = {
  "claudeAccount.page.failure.body": "请关闭此标签页，然后在 IncarnaMind 中重试。",
  "claudeAccount.page.failure.title": "未能使用 Claude 账号登录",
  "claudeAccount.page.success.body": "你可以关闭此标签页，回到 IncarnaMind。",
  "claudeAccount.page.success.title": "已使用 Claude 账号登录",
  "claudeAccount.problem.planLimit": "Claude 订阅的用量已达上限",
  "claudeAccount.problem.planLimitUntil": "Claude 订阅的用量已达上限，{time} 恢复",
  "claudeAccount.problem.refused": "Claude 拒绝了这次登录",
  "claudeAccount.problem.signInCancelled": "已取消登录 Claude，未保存任何内容",
  "claudeAccount.problem.signInExpired": "Claude 登录已过期",
  "claudeAccount.problem.signedOut": "你还没有登录 Claude",
  "claudeAccount.problem.unexpectedResponse": "Claude 返回了 IncarnaMind 无法识别的内容",
  "claudeAccount.wayBack.signIn": "用 Claude 账号登录",
} satisfies Record<keyof typeof english, string>;
