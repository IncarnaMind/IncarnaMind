import type { messages as english } from "../en/suggestions";

export const messages = {
  "suggestions.settings.allow": "允许…",
  "suggestions.settings.paused.consent": "已暂停：需要你允许向 {service} 发送正在写的内容。",
  "suggestions.settings.paused.local-mode": "已暂停：已开启“所有内容都留在这台电脑上”。",
  "suggestions.settings.paused.no-model": "已暂停：先在“设置 › AI”中设置 AI 模型。",
  "suggestions.settings.switch": "写作时根据我的文档给出建议",
  "suggestions.settings.tip": "用灰色文字建议下一句，并附引用。按 Tab 接受。",
  "suggestions.settings.title": "写作",
  "suggestions.settings.today": "今天：建议 {shown} 次，接受 {accepted} 次",
} satisfies Record<keyof typeof english, string>;
