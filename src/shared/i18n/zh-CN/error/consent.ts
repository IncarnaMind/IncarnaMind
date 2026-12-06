import type { messages as english } from "../../en/error/consent";

export const messages = {
  "error.consent.declined": "你已拒绝向 {service} 发送数据，因此没有发送任何内容。",
  "error.consent.needed": "等你允许向 {service} 发送数据后再继续，目前没有发送任何内容。",
  "error.consent.revoked": "已停止：你关闭了向 {service} 发送内容",
} satisfies Record<keyof typeof english, string>;
