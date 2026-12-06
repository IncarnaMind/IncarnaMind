import type { messages as english } from "../en/unexpectedEnd";

export const messages = {
  "unexpectedEnd.app": "IncarnaMind 意外关闭，你最后的改动可能未保存。",
  "unexpectedEnd.session": "Windows 关机或注销时，有 {count} 处改动尚未保存，其余内容都已保留。",
  "unexpectedEnd.session.note":
    "Windows 关机或注销时，“{name}”有 {count} 处改动尚未保存，其余内容都已保留。",
  "unexpectedEnd.session.note.one":
    "Windows 关机或注销时，“{name}”有 1 处改动尚未保存，其余内容都已保留。",
  "unexpectedEnd.session.one": "Windows 关机或注销时，有 1 处改动尚未保存，其余内容都已保留。",
  "unexpectedEnd.window": "这个窗口意外停止，已重新打开。你最后的改动可能未保存。",
  "unexpectedEnd.window.short": "这个窗口意外停止，已重新打开。",
} satisfies Record<keyof typeof english, string>;
