import type { messages as english } from "../../en/meetings/screen";

export const messages = {
  "meetings.screen.askExternal": "在通话助手中，你连接的 AI 会使用转写稿。",
  "meetings.screen.askModel":
    "要读取共享屏幕吗？你提问时，AI 模型会收到屏幕文字，需要时收到一张画面。",
  "meetings.screen.askProvider":
    "要读取共享屏幕吗？你提问时，{provider} 会收到屏幕文字，需要时收到一张画面。",
  "meetings.screen.choose": "选择窗口…",
  "meetings.screen.choosing": "正在开始读取窗口…",
  "meetings.screen.closed": "共享的窗口已关闭。",
  "meetings.screen.continue": "继续",
  "meetings.screen.decline": "这次不用",
  "meetings.screen.denied": "IncarnaMind 没有“屏幕录制”权限，所以不读取共享屏幕。",
  "meetings.screen.downloading":
    "正在读取“{window}”窗口 · 正在准备文字识别（{percent}%，共 {size}）",
  "meetings.screen.downloadingShared":
    "正在读取共享的窗口 · 正在准备文字识别（{percent}%，共 {size}）",
  "meetings.screen.explain": "macOS 会请求“屏幕录制”权限。只读取你选的窗口，什么都不保留。",
  "meetings.screen.failed": "无法读取共享屏幕。",
  "meetings.screen.look": "看一下屏幕",
  "meetings.screen.offer": "读取共享屏幕…",
  "meetings.screen.picker.body":
    "选择会议应用或通话所在的浏览器窗口。提问时，你选的模型可能收到窗口中的文字；如果问题需要看图，还可能收到一张截图。停止录音后，IncarnaMind 会删除画面和识别出的文字。",
  "meetings.screen.picker.cancel": "取消",
  "meetings.screen.picker.loading": "正在查找窗口…",
  "meetings.screen.picker.none": "没有可读取的窗口。打开会议后再试一次。",
  "meetings.screen.picker.read": "读取此窗口",
  "meetings.screen.picker.title": "选择要读取的窗口",
  "meetings.screen.reading": "正在读取“{window}”窗口",
  "meetings.screen.readingShared": "正在读取共享的窗口",
  "meetings.screen.retry": "重试",
  "meetings.screen.stop": "停止",
  "meetings.screen.use.budget": "这次用了屏幕文字。发送图片会超出费用上限。",
  "meetings.screen.use.limit": "这次用了屏幕文字。已达到本次会议的图片上限。",
  "meetings.screen.use.no-vision": "这次用了屏幕文字。你选的模型不支持图片。",
  "meetings.screen.use.picture": "看了共享屏幕",
  "meetings.screen.use.text": "读取了共享屏幕上的文字",
  "meetings.screen.wholeScreen": "只能读取一个窗口，不能读取整个屏幕：请选择会议所在的窗口。",
} satisfies Record<keyof typeof english, string>;
