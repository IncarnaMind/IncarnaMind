import type { messages as english } from "../en/canvas";

export const messages = {
  "canvas.written": "由 {agent} 编写。",
  "canvas.check.charts": "图表里的数字暂不核对。",
  "canvas.check.unread": "这个页面没有给出文字。请重新显示后再核对。",
  "canvas.cite.label": "引用 {n}：{document}，{location}",
  "canvas.cite.notFound": "未找到引用",
  "canvas.deleted": "这个页面已删除。",
  "canvas.frame": "{agent} 写的页面“{title}”",
  "canvas.link": "这个页面链接到 {site}。",
  "canvas.link.dismiss": "关闭",
  "canvas.link.open": "在浏览器中打开",
  "canvas.stopped.again": "重新显示",
  "canvas.stopped.crashed": "这个页面已停止运行。",
  "canvas.stopped.lastTime": "上次打开这个页面时，它停止了响应",
  "canvas.stopped.memory": "这个页面已停止：占用的内存超过了页面的上限。",
  "canvas.unchecked": "由 {agent} 编写，未对照你的文件核对。",
  "canvas.untitled": "页面",
} satisfies Record<keyof typeof english, string>;
