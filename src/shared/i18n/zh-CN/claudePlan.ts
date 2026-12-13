import type { messages as english } from "../en/claudePlan";

export const messages = {
  "claudePlan.account.unknown": "你的 Claude 账号",
  "claudePlan.cancel": "取消",
  "claudePlan.details": "详情",
  "claudePlan.failed": "未能登录 Claude",
  "claudePlan.failure.secretStorage": "无法安全保存 Claude 登录：没有可用的密钥环",
  "claudePlan.failure.timedOut": "Claude 登录未在时限内完成，未保存任何内容",
  "claudePlan.paste.continue": "完成登录",
  "claudePlan.paste.label": "Claude 页面上的代码",
  "claudePlan.paste.problem.not-sign-in-address": "这不是 Claude 页面上的代码。",
  "claudePlan.paste.problem.other-sign-in":
    "这个代码来自之前的一次登录。在刚打开的页面上登录后，再粘贴那里的代码。",
  "claudePlan.reopen": "重新打开登录页面",
  "claudePlan.signIn": "用 Claude 账号登录",
  "claudePlan.signOut": "退出登录",
  "claudePlan.signedIn": "已登录：{account}",
  "claudePlan.usage": "回答会计入你 Claude Pro、Max 或 Team 订阅的限额。",
  "claudePlan.waiting": "登录 Claude，然后粘贴它显示的代码。",
} satisfies Record<keyof typeof english, string>;
