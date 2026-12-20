import type { messages as english } from "../../en/claim/properties";

export const messages = {
  "claim.properties.author": "作者 {author}",
  "claim.properties.created": "创建时间 {date}（文件本身的日期）",
  "claim.properties.modified": "修改时间 {date}（文件本身的日期）",
  "claim.properties.name": "文件名“{name}”",
  "claim.properties.row": "“{document}”的文件属性：{property}",
  "claim.properties.size": "大小 {size}",
} satisfies Record<keyof typeof english, string>;
