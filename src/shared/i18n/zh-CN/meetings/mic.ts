import type { messages as english } from "../../en/meetings/mic";

export const messages = {
  "meetings.mic.pause": "暂停我的麦克风",
  "meetings.mic.pauseTip": "暂停我的麦克风，对方仍会录制",
  "meetings.mic.pauseTipKeys": "暂停我的麦克风，对方仍会录制（{keys}）",
  "meetings.mic.pausedSince": "我的麦克风自 {time} 起已暂停",
  "meetings.mic.pausedSpan": "我的麦克风在 {from}–{to} 暂停",
  "meetings.mic.resume": "恢复我的麦克风",
  "meetings.mic.resumeLine": "恢复",
  "meetings.mic.resumeTipKeys": "恢复我的麦克风（{keys}）",
} satisfies Record<keyof typeof english, string>;
