import type { messages as english } from "../../en/error/edit";

export const messages = {
  "error.edit.ask": "回答这次修改需要一个请求编号。",
  "error.edit.instructionTooLong": "修改说明不能超过 {max} 个字符。",
  "error.edit.noInstruction": "说明要修改什么，或要翻译成哪种语言。",
} satisfies Record<keyof typeof english, string>;
