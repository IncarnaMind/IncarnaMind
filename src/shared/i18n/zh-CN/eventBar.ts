import type { messages as english } from "../en/eventBar";

export const messages = {
  "eventBar.join": "加入并录制",
  "eventBar.joinTip": "打开会议链接并开始录制",
  "eventBar.label": "日历中的会议",
  "eventBar.record": "录制",
  "eventBar.startsIn": "{n} 分钟后开始",
  "eventBar.startsNow": "马上开始",
  "eventBar.today": "今天",
  "eventBar.tomorrow": "明天",
  "eventBar.when": "{day} {start}–{end}",
  "eventBar.with1": "与 {a}",
  "eventBar.with2": "与 {a} 和 {b}",
  "eventBar.withN": "与 {a}、{b} 等 {m} 人",
  "eventBar.yesterday": "昨天",
} satisfies Record<keyof typeof english, string>;
