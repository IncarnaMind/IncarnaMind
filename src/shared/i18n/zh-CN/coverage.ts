import type { messages as english } from "../en/coverage";

export const messages = {
  "coverage.askedAgain": "用其余 {count} 个文档重新回答",
  "coverage.askedAgain.one": "用其余 1 个文档重新回答",
  "coverage.largest": "先总结你 {total} 个文档中最大的 {count} 个。",
  "coverage.largest.rest": "总结其余 {count} 个",
  "coverage.main": "我选了{documents}作为主要文档。",
  "coverage.main.one": "我选了{document}作为主要文档。",
  "coverage.main.others": "换别的",
  "coverage.named": "我读的是{document}；另有 {count} 个文档也符合。",
  "coverage.named.one": "我读的是{document}；另有 1 个文档也符合。",
} satisfies Record<keyof typeof english, string>;
