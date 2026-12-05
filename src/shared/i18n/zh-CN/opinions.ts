import type { messages as english } from "../en/opinions";

export const messages = {
  "opinions.both.one.one": "1 处观点和 1 句关于本笔记的说明未纳入核对",
  "opinions.both.one.other": "1 处观点和 {itself} 句关于本笔记的说明未纳入核对",
  "opinions.both.other.one": "{opinions} 处观点和 1 句关于本笔记的说明未纳入核对",
  "opinions.both.other.other": "{opinions} 处观点和 {itself} 句关于本笔记的说明未纳入核对",
  "opinions.count": "{count} 处观点未纳入核对",
  "opinions.itself": "{count} 句关于本笔记的说明未纳入核对",
  "opinions.itself.one": "1 句关于本笔记的说明未纳入核对",
  "opinions.one": "1 处观点未纳入核对",
  "opinions.show": "查看",
} satisfies Record<keyof typeof english, string>;
