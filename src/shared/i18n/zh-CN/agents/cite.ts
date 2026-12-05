import type { messages as english } from "../../en/agents/cite";

export const messages = {
  "agents.cite.fileHidden":
    "IncarnaMind 不读取隐藏文件，也不读取隐藏文件夹或系统文件夹里的文件，所以无法引用它。",
  "agents.cite.fileKind": "IncarnaMind 无法读取这类文件，所以无法引用它。",
  "agents.cite.left.one":
    "为免结果过长，你的 {total} 条引文中最后 1 条没有核对：请在下一次调用中重新发送。",
  "agents.cite.left.other":
    "为免结果过长，你的 {total} 条引文中最后 {count} 条没有核对：请在下一次调用中重新发送这 {count} 条。",
} satisfies Record<keyof typeof english, string>;
