import type { messages as english } from "../en/artifacts";

export const messages = {
  "artifacts.actions.more": "“{name}”的更多操作",
  "artifacts.untitled": "未命名文件",
} satisfies Record<keyof typeof english, string>;
