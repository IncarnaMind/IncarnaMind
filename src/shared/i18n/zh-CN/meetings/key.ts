import type { messages as english } from "../../en/meetings/key";

export const messages = {
  "meetings.key.checking": "正在检查…",
  "meetings.key.get": "获取密钥",
  "meetings.key.line": "保存在这台电脑上，不会再显示。",
  "meetings.key.lineChecked":
    "保存在这台电脑上，不会再显示。保存时会先请 {provider} 检查这个密钥，这次请求不会读取你的任何内容。",
  "meetings.key.placeholder": "粘贴密钥",
  "meetings.key.save": "保存",
  "meetings.key.server": "服务器地址",
  "meetings.key.serverPlaceholder": "Deepgram 官方",
  "meetings.key.serverTip":
    "使用 Deepgram 时留空；也可粘贴 Cloudflare Workers AI 的 Nova-3 地址，或你自己服务器的地址。",
  "meetings.key.title": "{provider} 密钥",
} satisfies Record<keyof typeof english, string>;
