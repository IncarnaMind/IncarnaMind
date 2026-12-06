import type { messages as english } from "../en/panel";

export const messages = {
  "panel.failed": "此面板出错了",
  "panel.failed.window": "此窗口出错了",
  "panel.reload": "重新加载",
} satisfies Record<keyof typeof english, string>;
