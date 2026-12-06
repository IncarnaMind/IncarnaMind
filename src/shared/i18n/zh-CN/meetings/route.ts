import type { messages as english } from "../../en/meetings/route";

export const messages = {
  "meetings.route.agreement": "协议",
  "meetings.route.assemblyai": "AssemblyAI",
  "meetings.route.chooseAgain":
    "音频现在只留在这台电脑上。重新选择{provider}后，音频会发送到{region}。",
  "meetings.route.cloudLine":
    "录音期间，音频会发送给{provider}，同时发送你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。",
  "meetings.route.cloudLineAudio": "录音期间，音频会发送给{provider}。",
  "meetings.route.cloudOn": "用{provider}转写",
  "meetings.route.consent":
    "选择云服务后，录音期间会议音频会发送给该服务，同时发送你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。",
  "meetings.route.deepgram": "Deepgram",
  "meetings.route.elevenlabs": "ElevenLabs",
  "meetings.route.gemini": "Gemini",
  "meetings.route.gladia": "Gladia",
  "meetings.route.here": "在这台电脑上转写",
  "meetings.route.hereLine": "私密、免费",
  "meetings.route.languages": "{provider}不支持转写{languages}，这些语言的内容可能缺失或有误。",
  "meetings.route.local": "在这台电脑上",
  "meetings.route.openai": "OpenAI",
  "meetings.route.otherWays": "其他方式…",
  "meetings.route.ownKey": "你的{provider}密钥",
  "meetings.route.ownServer": "在你自己的服务器上",
  "meetings.route.paused": "已暂停：已开启“所有内容都留在这台电脑上”。",
  "meetings.route.perHour": "约每小时 {price}",
  "meetings.route.perHourFirst": "约每小时 {price}",
  "meetings.route.providerKey": "使用你的{provider}密钥",
  "meetings.route.qwen": "通义千问",
  "meetings.route.settingsLink": "设置 › AI",
  "meetings.route.slow": "这台电脑可能跟不上实时转写；云服务能让实时文字保持流畅。",
  "meetings.route.slowNoKey": "这台电脑上的实时文字可能会落后。",
  "meetings.route.soniox": "Soniox",
  "meetings.route.speakers": "实时区分发言人",
  "meetings.route.speechmatics": "Speechmatics",
  "meetings.route.use": "使用{provider}",
  "meetings.route.useHere": "改用这台电脑",
  "meetings.route.wayRow": "{provider} · 你的密钥",
  "meetings.route.waysNote":
    "选择后，录音期间会议音频会发送给该服务，同时发送你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。可在“设置 › 会议”中更改。",
  "meetings.route.xai": "xAI",
} satisfies Record<keyof typeof english, string>;
