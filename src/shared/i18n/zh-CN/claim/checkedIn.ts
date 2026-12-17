import type { messages as english } from "../../en/claim/checkedIn";

export const messages = {
  "claim.checkedIn": "已对照“{scope}”核对",
  "claim.checkedIn.citations": "已对照“{document}”中的引用核对",
  "claim.checkedIn.citations.more": "已对照“{document}”等 {total} 个文档中的引用核对",
  "claim.checkedIn.more": "已对照“{scope}”等 {total} 项核对",
  "claim.checkedIn.notRead": "未读取“{name}”",
  "claim.checkedIn.notRead.more": "未读取“{name}”等 {total} 个文档",
} satisfies Record<keyof typeof english, string>;
