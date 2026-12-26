import type { messages as english } from "../../en/error/startup";

export const messages = {
  "error.startup.body": "无法打开你的数据文件夹。\n\n{message}",
  "error.startup.busy": "可能另一个副本仍在启动，请稍后再试。",
  "error.startup.full": "磁盘已满。请先腾出一些空间，再重新打开 IncarnaMind。数据不会丢失。",
  "error.startup.held": "另一个程序正在使用 IncarnaMind 的数据。数据不会丢失。",
  "error.startup.installing": "正在安装更新。请等待安装完成，再重新打开 IncarnaMind。",
  "error.startup.library.backup": "如果备份过这个文件夹，请放回备份，再重新打开 IncarnaMind。",
  "error.startup.library.copy":
    "这台电脑上有 {when} 的副本。笔记、设置和各个 AI 可以读取的内容都会回到那一天。",
  "error.startup.library.damaged": "存放笔记的文件 incarnamind.db 已损坏。它在你的数据文件夹里：",
  "error.startup.library.empty": "存放笔记的文件 incarnamind.db 是空的。它在你的数据文件夹里：",
  "error.startup.library.missing": "数据文件夹里找不到存放笔记的文件 incarnamind.db：",
  "error.startup.library.notMoved": "无法从空白开始",
  "error.startup.library.notRestored": "无法恢复副本",
  "error.startup.library.openAnyway": "仍然打开",
  "error.startup.library.restore": "恢复 {when} 的副本",
  "error.startup.library.restoreMoves":
    "恢复前，现有的文件会先移到“Old data”文件夹里。副本之后创建的会议，其录音会移到其中并一直保留，直到你将其删除。",
  "error.startup.library.restoreTitle": "从副本恢复笔记",
  "error.startup.library.show": "显示文件夹",
  "error.startup.library.startEmpty": "从空白开始",
  "error.startup.library.startEmptyMoves":
    "“从空白开始”会打开没有笔记的 IncarnaMind，这些文件保留在“Old data”文件夹里。",
  "error.startup.newer.body": "较新版本的 IncarnaMind 保存了这些数据。更新后即可打开，数据未改动。",
  "error.startup.newer.download": "下载最新版本",
  "error.startup.newer.quit": "退出",
  "error.startup.newer.title": "更新 IncarnaMind 才能打开你的数据",
  "error.startup.quitting": "另一个副本尚未退出。请等待它退出，再重新打开 IncarnaMind。",
  "error.startup.readOnly":
    "IncarnaMind 无法修改数据文件夹里的文件：\n\n{folder}\n\n请允许修改，再重新打开。数据不会丢失。",
  "error.startup.relaunch": "重新启动",
  "error.startup.stalled": "另一个副本正在退出。请重新打开 IncarnaMind，数据未改动。",
  "error.startup.starting": "另一个副本尚未完成启动。请稍候，再重新打开 IncarnaMind。",
  "error.startup.title": "IncarnaMind 无法启动",
  "error.startup.update.body": "更新到 {new} 可能没有完成，当前版本（{old}）不会打开你的数据。",
  "error.startup.update.title": "需要安装最新版本",
  "error.startup.update.unknown": "更新可能没有完成，当前版本不会打开你的数据。",
  "error.startup.update.withCurrent": "更新可能没有完成，当前版本（{old}）不会打开你的数据。",
  "error.startup.update.withTarget": "更新到 {new} 可能没有完成，当前版本不会打开你的数据。",
} satisfies Record<keyof typeof english, string>;
