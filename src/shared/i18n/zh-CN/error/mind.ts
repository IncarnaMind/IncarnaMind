import type { messages as english } from "../../en/error/mind";

export const messages = {
  "error.mind.missedChange": "这次改动依赖一处笔记没有收到的改动，所以没有保存。",
  "error.mind.newerVersion": "这是较新版本的 IncarnaMind 创建的。更新后才能打开。",
  "error.mind.newerVersionEdit": "较新版本的 IncarnaMind 修改过这篇笔记。更新后即可编辑。",
  "error.mind.notFound": "这篇笔记不存在或已删除。",
  "error.mind.notFromWord": "这篇笔记不是从 Word 文件导入的，没有可添加的原文件。",
} satisfies Record<keyof typeof english, string>;
