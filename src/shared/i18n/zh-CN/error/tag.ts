import type { messages as english } from "../../en/error/tag";

export const messages = {
  "error.tag.descriptionTooLong": "标签描述不能超过 {max} 个字符。",
  "error.tag.mergeIntoItself": "标签不能合并到自身。",
  "error.tag.mergeTwice": "一个标签不能同时合并到两个标签，也不能既保留又被合并掉。",
  "error.tag.nameEmpty": "标签名称不能为空。",
  "error.tag.nameTaken": "已有名为“{name}”的标签。",
  "error.tag.nameTooLong": "标签名称不能超过 {max} 个字符。",
  "error.tag.notFound": "这个标签不存在或已删除。",
} satisfies Record<keyof typeof english, string>;
