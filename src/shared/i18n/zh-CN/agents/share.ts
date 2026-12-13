import type { messages as english } from "../../en/agents/share";

export const messages = {
  "agents.share.all": "我的全部文档和笔记，包括以后添加的",
  "agents.share.folders": "选择文件夹",
} satisfies Record<keyof typeof english, string>;
