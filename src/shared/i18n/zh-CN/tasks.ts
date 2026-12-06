import type { messages as english } from "../en/tasks";

export const messages = {
  "tasks.chip.label": "任务：{summary}",
  "tasks.chip.needsYou": "{count} 个需要你处理",
  "tasks.chip.running": "{count} 个进行中",
  "tasks.group.needsYou": "需要你处理",
  "tasks.group.recent": "最近 7 天",
  "tasks.group.running": "进行中",
  "tasks.popover.empty": "还没有任务。开始研究或对比后，任务会显示在这里。",
  "tasks.popover.label": "任务",
  "tasks.row.recentTitle": "{task}：{mind}",
} satisfies Record<keyof typeof english, string>;
