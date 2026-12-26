import type { messages as english } from "../../en/meetings/start";

export const messages = {
  "meetings.start.audio": "音频",
  "meetings.start.copied": "已复制",
  "meetings.start.copyNotice": "复制提示语",
  "meetings.start.dismiss": "不录制，保留为笔记（Esc）",
  "meetings.start.label": "开始会议",
  "meetings.start.noticeText":
    "我正在用 IncarnaMind 录制本次会议来做笔记，录音只保存在我的电脑上，通常一天后删除。",
  "meetings.start.noticeText.screen":
    "如果我在会议中向 AI 共享窗口，提问时，它可能收到窗口中的文字或一张画面。会议结束后，IncarnaMind 会删除截取的画面和识别出的文字。",
  "meetings.start.noticeTextKept":
    "我正在用 IncarnaMind 录制本次会议来做笔记，录音只保存在我的电脑上，直到我删除。",
  "meetings.start.record": "开始录制",
  "meetings.start.tell": "告诉所有人你在录制",
} satisfies Record<keyof typeof english, string>;
