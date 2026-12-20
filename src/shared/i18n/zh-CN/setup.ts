import type { messages as english } from "../en/setup";

export const messages = {
  "setup.key.check": "检查密钥",
  "setup.key.checking": "正在检查密钥…",
  "setup.key.placeholder": "粘贴 API 密钥",
  "setup.services.failed": "无法读取转写服务",
  "setup.step.useThis": "使用这个",
} satisfies Record<keyof typeof english, string>;
