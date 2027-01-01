import type { messages as english } from "../en/feedback";

export const messages = {
  "feedback.bug.lead": "发现了问题？",
  "feedback.bug.link": "在 GitHub 上报告（公开）",
  "feedback.cancel": "取消",
  "feedback.note":
    "反馈会在浏览器中打开一份表单，并自动填入应用版本（{version}）和系统（{system}），不会发送其他内容。",
  "feedback.open": "打开表单",
  "feedback.report": "保存问题报告…",
  "feedback.report.note":
    "如需我们查找原因，请保存问题报告并附在表单中。报告只包含步骤、版本和错误，不包含你的文字或文件名。",
  "feedback.report.saved": "已保存问题报告",
  "feedback.system.inset": "macOS",
  "feedback.system.native": "Linux",
  "feedback.system.overlay": "Windows",
  "feedback.title": "发送反馈",
} satisfies Record<keyof typeof english, string>;
