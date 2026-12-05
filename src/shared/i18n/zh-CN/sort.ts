import type { messages as english } from "../en/sort";

export const messages = {
  "sort.added": "添加日期",
  "sort.ascending": "升序",
  "sort.bar": "排序：{by}",
  "sort.bar.label": "排序方式：{by}，{direction}。更改",
  "sort.descending": "降序",
  "sort.foldersFirst": "文件夹在前",
  "sort.kind": "类型",
  "sort.menu": "排序方式…",
  "sort.menu.label": "排序方式",
  "sort.modified": "修改日期",
  "sort.name": "名称",
  "sort.sidebar": "文件夹排序",
  "sort.useForAll": "用于所有文件夹",
} satisfies Record<keyof typeof english, string>;
