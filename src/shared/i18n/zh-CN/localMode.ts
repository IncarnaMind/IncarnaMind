import type { messages as english } from "../en/localMode";

export const messages = {
  "localMode.change": "更改",
  "localMode.chosen": "使用 {model} · 所有内容都留在这台电脑上",
  "localMode.chosen.undone": "已关闭“所有内容都留在这台电脑上” · 仍在使用 {model}",
  "localMode.keep.agents.one": "1 个已连接的智能体",
  "localMode.turnOff": "允许使用云端模型",
  "localMode.turnedOff": "已关闭“所有内容都留在这台电脑上”",
  "localMode.turnedOn": "已开启“所有内容都留在这台电脑上”",
} satisfies Record<keyof typeof english, string>;
