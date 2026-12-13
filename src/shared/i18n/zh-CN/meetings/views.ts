import type { messages as english } from "../../en/meetings/views";

export const messages = {
  "meetings.views.besideCommand": "在右侧一栏中打开转写稿",
  "meetings.views.label": "会议视图",
  "meetings.views.mine": "我的笔记",
  "meetings.views.notes": "笔记",
  "meetings.views.showMine": "显示我的笔记",
  "meetings.views.showNotes": "显示笔记",
  "meetings.views.showTranscript": "显示转写稿",
  "meetings.views.transcript": "转写稿",
} satisfies Record<keyof typeof english, string>;
