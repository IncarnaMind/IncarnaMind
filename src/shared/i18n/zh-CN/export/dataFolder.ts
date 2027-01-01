import type { messages as english } from "../../en/export/dataFolder";

export const messages = {
  "export.dataFolder.backup": "备份时请先退出，再复制它。",
  "export.dataFolder.body": "你在 IncarnaMind 中的所有内容都在这个文件夹里。",
  "export.dataFolder.logs.tip":
    "日志记录 IncarnaMind 的运行情况，便于排查问题。绝不包含你的文档内容、笔记、问题、回答或密钥。",
  "export.dataFolder.newComputer": "换到新电脑",
  "export.dataFolder.open": "打开数据文件夹",
  "export.dataFolder.openLogs": "打开日志文件夹",
  "export.dataFolder.ownAi": "你自己的 AI 在它旁边的一个文件夹里工作。",
  "export.dataFolder.title": "数据文件夹",
} satisfies Record<keyof typeof english, string>;
