import type { messages as english } from "../../en/export/unnamedSources";

export const messages = {
  "export.unnamedSources.folder": "“{folder}”",
  "export.unnamedSources.one": "有 1 个来源未写出名称：仅在{folders}内使用",
  "export.unnamedSources.other": "有 {count} 个来源未写出名称：仅在{folders}内使用",
  "export.unnamedSources.someFolder": "所在文件夹",
} satisfies Record<keyof typeof english, string>;
