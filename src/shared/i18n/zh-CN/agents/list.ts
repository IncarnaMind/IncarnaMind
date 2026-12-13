import type { messages as english } from "../../en/agents/list";

export const messages = {
  "agents.list.noParts": "内容太多，这里无法分成几部分：请用搜索。",
  "agents.list.notCounted":
    "本次列表未统计部分数：用 folderId 和 part 1 调用 read_passages 即可统计。",
  "agents.list.reading":
    "带有 parts 和 plan 时，read_passages 可读取文件夹全文。查找某个事实时请用搜索；要看开头或结尾等具体位置时，直接读对应的部分；涉及全文的请求可一次读取全部部分，达到 {tokens} 个 token 及以上时每次按顺序读几部分，并在回答中说明哪些部分没有读。",
} satisfies Record<keyof typeof english, string>;
