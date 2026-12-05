import type { messages as english } from "../../en/error/transcription";

export const messages = {
  "error.transcription.keyMissing": "请先粘贴密钥。",
  "error.transcription.keyRefused": "{service} 不接受这个密钥。请重新复制后粘贴到这里。",
  "error.transcription.localMode": "会议音频无法发送给云服务：已开启“所有内容都留在这台电脑上”。",
  "error.transcription.noKey": "请先添加 {service} 密钥。",
  "error.transcription.noOwnKey": "这个转写服务使用你在“设置 › AI”中设置的密钥。",
  "error.transcription.serverEncrypted":
    "会议音频只能加密发送到其他电脑：请使用 wss:// 或 https:// 地址。",
  "error.transcription.serverScheme": "服务器地址必须以 wss:// 或 https:// 开头。",
  "error.transcription.unknownService": "这不是转写服务。",
  "error.transcription.unreachable": "无法连接 {service}。请检查网络后重试。",
} satisfies Record<keyof typeof english, string>;
