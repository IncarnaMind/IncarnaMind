import type { messages as english } from "../../en/error/secrets";

export const messages = {
  "error.secrets.plainText": "没有运行密钥环，密钥会以明文保存。请启动 GNOME Keyring 或 KWallet。",
  "error.secrets.unencrypted": "此系统无法加密 API 密钥，因此无法保存密钥。",
} satisfies Record<keyof typeof english, string>;
