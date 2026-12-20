import type { messages as english } from "../en/tags";

export const messages = {
  "tags.kind.book": "书籍",
  "tags.kind.contract": "合同",
  "tags.kind.invoice": "发票",
  "tags.kind.letter": "信函",
  "tags.kind.meetingNotes": "会议记录",
  "tags.kind.paper": "论文",
  "tags.kind.pitchDeck": "融资路演",
  "tags.kind.report": "报告",
  "tags.kind.slides": "幻灯片",
  "tags.kind.statement": "对账单",
} satisfies Record<keyof typeof english, string>;
