import type { messages as english } from "../en/problemReport";

export const messages = {
  "problemReport.computer": "电脑：内存 {memory}，存放笔记的磁盘还剩 {free}",
  "problemReport.failed": "无法保存报告",
  "problemReport.log":
    "以下是应用最近一天的步骤和错误，时间为 UTC。{mark} 表示已略去的文字，因此这里没有你写的内容或文件名。",
  "problemReport.noLog": "无法读取日志，因此这里没有步骤和错误。",
  "problemReport.noProgram": "AI 程序：尚未查找",
  "problemReport.notInstalled": "尚未安装的 AI 程序：{programs}",
  "problemReport.oneDrive": "桌面位于 OneDrive 中。",
  "problemReport.program": "AI 程序：{program}，{state}",
  "problemReport.program.other": "无法使用",
  "problemReport.program.ready": "可以使用",
  "problemReport.program.signedOut": "尚未登录",
  "problemReport.program.tooOld": "版本过旧",
  "problemReport.save.title": "保存问题报告",
  "problemReport.saved": "保存时间：{time}",
  "problemReport.system": "系统：{system}，语言 {language}",
  "problemReport.title": "IncarnaMind 问题报告",
  "problemReport.version": "IncarnaMind：{version}",
} satisfies Record<keyof typeof english, string>;
