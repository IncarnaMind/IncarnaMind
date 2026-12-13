import type { messages as english } from "../../en/error/path";

export const messages = {
  "error.path.noFolder": "这个路径下没有文件夹。",
  "error.path.notFolder": "这个路径不是文件夹。",
} satisfies Record<keyof typeof english, string>;
