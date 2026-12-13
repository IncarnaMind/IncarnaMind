import type { messages as english } from "../../en/claim/properties";

export const messages = {
  "claim.properties.author": "作者 {author}",
  "claim.properties.computerOnly": "只有这台电脑记录的日期：{date}。复制或下载文件会改变这个日期。",
  "claim.properties.created": "创建时间 {date}（文件本身的日期）",
  "claim.properties.modified": "修改时间 {date}（文件本身的日期）",
  "claim.properties.name": "文件名“{name}”",
  "claim.properties.row": "“{document}”的文件属性：{property}",
  "claim.properties.size": "大小 {size}",
} satisfies Record<keyof typeof english, string>;
