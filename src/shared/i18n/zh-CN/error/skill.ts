import type { messages as english } from "../../en/error/skill";

export const messages = {
  "error.skill.builtInName": "已有内置技能名为“{name}”。请在 SKILL.md 中换个名字。",
  "error.skill.notFound": "这个技能不存在或已移除。",
  "error.skill.previewExpired": "这个技能的预览已失效，请重新选择。",
} satisfies Record<keyof typeof english, string>;
