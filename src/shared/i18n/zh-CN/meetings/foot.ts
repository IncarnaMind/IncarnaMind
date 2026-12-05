import type { messages as english } from "../../en/meetings/foot";

export const messages = {
  "meetings.foot.hide": "隐藏转写稿（{keys}）",
  "meetings.foot.languageTip": "转写稿的语言",
  "meetings.foot.micDenied": "IncarnaMind 无法使用你的麦克风",
  "meetings.foot.micEnded": "麦克风已断开",
  "meetings.foot.micMissing": "找不到麦克风",
  "meetings.foot.micSilent": "听不到你的麦克风",
  "meetings.foot.pause": "暂停",
  "meetings.foot.resume": "继续录制",
  "meetings.foot.resumeTip": "继续录制这场会议",
  "meetings.foot.screen": "共享屏幕…",
  "meetings.foot.show": "显示转写稿（{keys}）",
  "meetings.foot.tell": "告诉所有人你正在录音。",
  "meetings.foot.tip": "正在这台电脑上转写。转写稿在这里打开。告诉所有人你正在录音。",
  "meetings.foot.tipClose": "关闭",
  "meetings.foot.tipCloud": "正在用{provider}转写。转写稿在这里打开。告诉所有人你正在录音。",
  "meetings.foot.writeNotes": "整理笔记",
  "meetings.foot.writeNotesRequest": "根据通话整理笔记",
} satisfies Record<keyof typeof english, string>;
