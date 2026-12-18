import type { messages as english } from "../en/tags";

export const messages = {
  "tags.kind.book": "书籍",
  "tags.kind.book.description": "一本书、其中的章节，或一份手册。",
  "tags.kind.contract": "合同",
  "tags.kind.contract.description": "双方或多方之间的协议，例如合同、租约、保密协议或工作说明书。",
  "tags.kind.invoice": "发票",
  "tags.kind.invoice.description": "就已提供的商品或服务开具的账单、收据或报销单。",
  "tags.kind.letter": "信函",
  "tags.kind.letter.description": "写给某人的信件或正式通知。",
  "tags.kind.meetingNotes": "会议记录",
  "tags.kind.meetingNotes.description": "会议、通话、面谈或复盘的记录或纪要。",
  "tags.kind.paper": "论文",
  "tags.kind.paper.description": "研究或学术论文，例如期刊文章、预印本或学位论文。",
  "tags.kind.pitchDeck": "融资路演",
  "tags.kind.pitchDeck.description": "面向投资人的融资路演稿或商业计划书。",
  "tags.kind.report": "报告",
  "tags.kind.report.description": "呈现调查结果、数据、分析或进展的报告。",
  "tags.kind.slides": "幻灯片",
  "tags.kind.slides.description": "演示文稿。",
  "tags.kind.statement": "对账单",
  "tags.kind.statement.description": "银行、信用卡或供应商的对账单。",
} satisfies Record<keyof typeof english, string>;
