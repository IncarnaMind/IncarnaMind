import type { messages as english } from "../en/localModel";

export const messages = {
  "localModel.open": "打开 Ollama",
  "localModel.opening": "正在打开 Ollama…",
  "localModel.recommended": "推荐使用 {model}（3.3 GB），只需下载一次。",
} satisfies Record<keyof typeof english, string>;
