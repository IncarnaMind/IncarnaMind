import type { messages as english } from "../../en/meetings/script";

export const messages = {
  "meetings.script.body": "无论语音模型写成哪种，都按这种字形写出。",
  "meetings.script.simplified": "简体",
  "meetings.script.title": "转写稿中的中文",
  "meetings.script.traditional": "繁体",
} satisfies Record<keyof typeof english, string>;
