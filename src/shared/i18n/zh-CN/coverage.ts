import type { messages as english } from "../en/coverage";

export const messages = {
  "coverage.largest": "先总结你 {total} 个文档中最大的 {count} 个。",
  "coverage.largest.rest": "总结其余 {count} 个",
  "coverage.main": "我选了{documents}作为主要文档。",
  "coverage.main.others": "换别的",
} satisfies Record<keyof typeof english, string>;
