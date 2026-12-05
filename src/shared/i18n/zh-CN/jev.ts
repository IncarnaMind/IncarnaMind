import type { messages as english } from "../en/jev";

export const messages = {
  "jev.form.advanced": "服务器、模型与最低概率",
  "jev.form.apiKey": "Jev API 密钥",
  "jev.form.endpoint": "服务器地址（可选）",
  "jev.form.endpointHint": "使用 TypeSafe 的 Jev 时留空；兼容服务器请填写其地址。",
  "jev.form.model": "模型（可选）",
  "jev.form.save": "用 Jev 打标签",
  "jev.form.sends": "会把文档内容发送给 Jev 用于打标签。",
  "jev.form.suggestFrom": "建议的最低概率（%）",
  "jev.form.suggestHint": "Jev 给出的概率低于这个值的标签不会被建议。",
  "jev.settings.title": "TypeSafe Jev",

  "jev.waiting.notice": "“整理和标签”有可用的模型后，会自动打标签。",
  "jev.waiting.permission": "允许把文档文字发送给 {service} 后再打标签。",
} satisfies Record<keyof typeof english, string>;
