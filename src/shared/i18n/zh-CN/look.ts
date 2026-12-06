import type { messages as english } from "../en/look";

export const messages = {
  "look.command.plain": "外观：普通笔记",
  "look.command.word": "外观：Word 文件原样",
  "look.fonts.missing": "{count} 种字体未安装，已用最接近的字体显示",
  "look.fonts.missing.one": "1 种字体未安装，已用最接近的字体显示",
  "look.fonts.separator": "、",
  "look.keywords": "Word 样式 格式 普通",
  "look.plain": "普通笔记",
  "look.title": "外观",
  "look.word": "Word 文件原样",
} satisfies Record<keyof typeof english, string>;
