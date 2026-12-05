import type { messages as english } from "../en/checkButton";

export const messages = {
  "checkButton.checking": "正在核对 {done}/{total}…",
  "checkButton.checking.uncounted": "正在核对…",
  "checkButton.reading": "正在读取…",
} satisfies Record<keyof typeof english, string>;
