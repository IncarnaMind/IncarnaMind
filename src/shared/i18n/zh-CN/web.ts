import type { messages as english } from "../en/web";

export const messages = {
  "web.call.notSaved": "无法保存 {address}：{reason}",
  "web.call.open": "打开",
  "web.call.pages": "{count} 个网页",
  "web.call.pages.one": "1 个网页",
  "web.call.reading": "正在读取 {address}…",
  "web.call.saved": "已保存“{name}”",
  "web.call.searchFailed": "无法联网搜索“{query}”",
  "web.call.searched": "已联网搜索“{query}”",
  "web.call.searching": "正在联网搜索“{query}”…",
  "web.settings.keepLook": "保留网页原貌",
  "web.settings.localMode": "不可用：已开启“所有内容都留在这台电脑上”。",
  "web.settings.pages.title": "保存的网页",
  "web.settings.supported": "{model} 通过 {provider} 联网搜索。",
  "web.settings.unsupported": "{provider} 没有联网搜索，{model} 不会联网。",
} satisfies Record<keyof typeof english, string>;
