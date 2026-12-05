import type { messages as english } from "../../en/error/openAtLogin";

export const messages = {
  "error.openAtLogin.notWritten":
    "无法修改 {path}，登录时由它打开 IncarnaMind。请检查它的权限，或移除它。",
  "error.openAtLogin.unsupported": "这个版本的 IncarnaMind 无法在登录时打开。",
} satisfies Record<keyof typeof english, string>;
