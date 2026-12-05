import type { messages as english } from "../en/startGuide";

export const messages = {
  "startGuide.ask.body": "按 {shortcut} 提问，一键把回答加入笔记。",
  "startGuide.ask.example": "例如：这些报告对第三季度营收是怎么说的？",
  "startGuide.ask.title": "提一个问题",
  "startGuide.check.body": "{mark} 表示在文档中找到了引文。点击即可打开那一页。",
  "startGuide.check.title": "核对每个说法的出处",
  "startGuide.documents.addFiles": "添加文档…",
  "startGuide.documents.apps": "回答也能在 Notion、Google Drive 等应用中查找，但不附可核对的引用。",
  "startGuide.documents.body":
    "PDF、Word、PowerPoint、Excel、Markdown 或文本。除非你编辑演示文稿或确认修改，否则不会改动你的文件。",
  "startGuide.documents.connectApp": "连接应用…",
  "startGuide.documents.linkFolder": "关联文件夹…",
  "startGuide.documents.linkFolder.tip": "同步到这台电脑的 Google Drive 或 OneDrive 文件夹也可以。",
  "startGuide.documents.title": "添加文档，或连接应用",
  "startGuide.example.lead": "想先看看效果？",
  "startGuide.example.open": "打开示例笔记",
  "startGuide.title": "三步开始",
} satisfies Record<keyof typeof english, string>;
