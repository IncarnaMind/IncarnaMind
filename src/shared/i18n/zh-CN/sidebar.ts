import type { messages as english } from "../en/sidebar";

export const messages = {
  "sidebar.all": "全部",
  "sidebar.conversations": "对话",
  "sidebar.conversation.more": "“{name}”的更多操作",
  "sidebar.conversation.renameLabel": "“{name}”的新名称",
  "sidebar.conversation.ended.landed": "已完成",
  "sidebar.conversation.ended.failed": "未完成",
  "sidebar.conversations.empty": "还没有对话。",
  "sidebar.folders": "文件夹",
  "sidebar.hidden.announce": "侧边栏已隐藏",
  "sidebar.hide": "隐藏侧边栏",

  "sidebar.label": "侧边栏",
  "sidebar.newMind": "新建笔记",
  "sidebar.notes": "笔记",
  "sidebar.plus": "新建或添加",
  "sidebar.plus.addDocuments": "添加文档…",
  "sidebar.plus.addWebPage": "添加网页…",
  "sidebar.plus.findSources": "查找资料…",
  "sidebar.plus.linkFolder": "关联文件夹…",
  "sidebar.plus.more": "更多",
  "sidebar.resize": "调整侧边栏宽度",
  "sidebar.search": "搜索",
  "sidebar.settings": "设置",
  "sidebar.show": "显示侧边栏",
  "sidebar.shown.announce": "侧边栏已显示",
} satisfies Record<keyof typeof english, string>;
