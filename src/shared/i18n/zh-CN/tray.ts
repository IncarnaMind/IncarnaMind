import type { messages as english } from "../en/tray";

export const messages = {
  "tray.open": "打开 IncarnaMind",
  "tray.quit": "退出 IncarnaMind",
  "tray.recording": "正在录制 · {name}",
  "tray.settings": "设置…",
  "tray.stopRecording": "停止录制",
  "tray.tooltip.recording": "IncarnaMind · 正在录制 {time}",
} satisfies Record<keyof typeof english, string>;
