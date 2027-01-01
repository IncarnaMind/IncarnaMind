import type { messages as english } from "../en/localMode";

export const messages = {
  "localMode.turnOff": "允许使用云端模型",
  "localMode.turnedOff": "已关闭“所有内容都留在这台电脑上”",
  "localMode.turnedOn": "已开启“所有内容都留在这台电脑上”",
} satisfies Record<keyof typeof english, string>;
