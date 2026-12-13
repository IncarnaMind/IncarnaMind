import type { messages as english } from "../en/sandbox";

export const messages = {
  "sandbox.off": "应用正在没有沙盒的情况下运行",
  "sandbox.off.fix": "如何解决",
} satisfies Record<keyof typeof english, string>;
