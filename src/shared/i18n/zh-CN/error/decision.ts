import type { messages as english } from "../../en/error/decision";

export const messages = {
  "error.decision.alibabaWorkspace": "填写你的百炼工作空间 ID，与工作空间接入地址中的一致。",
  "error.decision.checkFailed": "无法通过 {provider} 检查密钥：{message}",
  "error.decision.cloudflareAccount":
    "填写你的 Cloudflare 账户 ID：32 位字母和数字，可在 Workers AI 页面找到。",
  "error.decision.keyRefused": "{provider} 不接受这个密钥：{message}",
  "error.decision.unknownHost": "这不是可用的分类模型服务。",
} satisfies Record<keyof typeof english, string>;
