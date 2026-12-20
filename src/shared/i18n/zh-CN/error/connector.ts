import type { messages as english } from "../../en/error/connector";

export const messages = {
  "error.connector.notFound": "这个连接器不存在。",
} satisfies Record<keyof typeof english, string>;
