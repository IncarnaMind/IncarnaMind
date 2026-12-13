import type { messages as english } from "../en/contradictions";

export const messages = {
  "contradictions.after": "“{document}”更新后：{result}",
  "contradictions.ask": "要对照这个文件夹中的其他文档，核对有引用的 {count} 句吗？",
  "contradictions.ask.one": "要对照这个文件夹中的其他文档，核对有引用的这 1 句吗？",
  "contradictions.cancel": "暂不",
  "contradictions.check": "核对",
  "contradictions.command": "核对矛盾",
  "contradictions.command.keywords": "矛盾 冲突 与文档矛盾 引用 说法 文件夹",
  "contradictions.command.purpose": "你的文档与这篇笔记的引用不一致的地方",
  "contradictions.found": "有引用的 {count} 句中有 {contradicted} 句与文档矛盾",
  "contradictions.none": "有引用的 {count} 句都没有发现矛盾",
  "contradictions.none.one": "有引用的这 1 句没有发现矛盾",
  "contradictions.noneChecked": "有引用的 {count} 句都未能核对",
  "contradictions.noneChecked.one": "有引用的这 1 句未能核对",
  "contradictions.notChecked": "{count} 句未核对",
} satisfies Record<keyof typeof english, string>;
