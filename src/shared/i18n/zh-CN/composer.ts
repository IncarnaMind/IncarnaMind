import type { messages as english } from "../en/composer";

export const messages = {
  "composer.chip.area": "图 · {location}",
  "composer.chip.figure": "图",
  "composer.chip.rowsOnly": "第 {range} 行",
  "composer.chip.rowsWithSheet": "{sheet} · 第 {range} 行",
  "composer.chip.slide": "{document} · 第 {range} 张幻灯片",
  "composer.model.localModeOff": "不可用：已开启“所有内容都留在这台电脑上”",

  "composer.scope.all": "全部文档",
  "composer.scope.change": "{name}。更改搜索范围（@）",
  "composer.scope.leftOut": "全部文档 · 已排除 {count} 个文件夹",
  "composer.scope.leftOut.one": "全部文档 · 已排除 1 个文件夹",
  "composer.scope.leftOut.short": "全部文档 · 已排除 {count} 个",
} satisfies Record<keyof typeof english, string>;
