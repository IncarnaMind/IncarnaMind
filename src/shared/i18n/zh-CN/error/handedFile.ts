import type { messages as english } from "../../en/error/handedFile";

export const messages = {
  "error.handedFile.notFound": "这个文件不存在或已删除。",
  "error.handedFile.notThere":
    "它已不在 AI 生成它的位置，或者内容已经变了。可以另存一份，得到这里显示的版本",
  "error.handedFile.copyChanged": "IncarnaMind 保存的这个版本已无法读取，因此没有保存任何内容。",
  "error.handedFile.changed":
    "尚未发送：这个文件在磁盘上已更改，现在显示的是新版本。请先看看还有哪些地方需要确认，再重新发送。",
} satisfies Record<keyof typeof english, string>;
