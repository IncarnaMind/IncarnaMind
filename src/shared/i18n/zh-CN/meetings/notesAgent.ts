import type { messages as english } from "../../en/meetings/notesAgent";

export const messages = {
  "meetings.notesAgent.default": "优先使用 IncarnaMind 配置的模型",
  "meetings.notesAgent.disconnected": "已断开连接的 AI",
  "meetings.notesAgent.disconnectedNamed": "{ai}（未连接）",
  "meetings.notesAgent.needsAccess": "{agent} 需要能读取会议笔记和转写稿各自所在的文件夹。",
  "meetings.notesAgent.noneReady": "暂无可用 AI",
  "meetings.notesAgent.open": "用 {agent} 整理会议笔记",
  "meetings.notesAgent.perNote": "随笔记而定",
  "meetings.notesAgent.ready": "会议转写稿已就绪。",
  "meetings.notesAgent.setting": "整理会议笔记的 AI",
  "meetings.notesAgent.settings": "设置 › AI",
  "meetings.notesAgent.unavailable": "请在设置中重新连接 AI 或恢复访问权限。",
  "meetings.notesAgent.unshared": "要用 {agent} 整理，请将这篇会议笔记移到已与它共享的文件夹。",
} satisfies Record<keyof typeof english, string>;
