import type { messages as english } from "../../en/error/transcript";

export const messages = {
  "error.transcript.speakerNameIsLabel":
    "“{name}”是转写稿标注发言人的方式。请输入这个人的名字，或在上方选择。",
  "error.transcript.speakersOfTranscript": "只能为转写稿中的发言人命名。",
  "error.transcript.speakersUnheld": "无法保存发言人：名字为 1 到 60 个字符，“我”始终是你。",
  "error.transcript.tagWithNote": "请改为给会议的笔记加标签。",
  "error.transcript.withNote": "会议的转写稿随笔记一起移动和删除。请移动或删除笔记。",
} satisfies Record<keyof typeof english, string>;
