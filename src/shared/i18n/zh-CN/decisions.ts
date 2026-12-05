import type { messages as english } from "../en/decisions";

export const messages = {
  "decisions.account.alibaba-workspace": "工作空间 ID",
  "decisions.account.change": "更改工作空间…",
  "decisions.account.cloudflare-account": "账户 ID",
  "decisions.account.hint.alibaba-workspace": "在百炼控制台的工作空间接入地址中。",
  "decisions.account.hint.cloudflare-account": "在 Cloudflare 控制台的 Workers AI 页面。",
  "decisions.form.apiKey": "{provider} API 密钥",
  "decisions.usesKey": "使用你已连接的{provider}",
} satisfies Record<keyof typeof english, string>;
