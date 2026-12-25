import type { messages as english } from "../../en/error/signIn";

export const messages = {
  "error.signIn.storeHeld": "另一个程序正在使用保存登录信息的文件，请稍后重试。",
  "error.signIn.storeUnreadable":
    "保存登录信息的文件已损坏，无法读取 {provider} 登录信息。重新登录也无法修复。",
  "error.signIn.unreadable":
    "无法读取保存在这台电脑上的 {provider} 登录信息。重新登录会写入新的登录信息。",
} satisfies Record<keyof typeof english, string>;
