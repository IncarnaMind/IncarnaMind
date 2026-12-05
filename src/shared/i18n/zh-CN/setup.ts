import type { messages as english } from "../en/setup";

export const messages = {
  "setup.key.check": "检查密钥",
  "setup.key.checking": "正在检查密钥…",
  "setup.key.placeholder": "粘贴 API 密钥",
  "setup.ready.generic": "你的 AI 模型可以使用了",
  "setup.services.failed": "无法读取转写服务",
  "setup.sorting.chat": "标签和文件夹使用 {model}",
  "setup.sorting.chat.hints": "如需会议提示，请选择支持这项功能的模型。",
  "setup.sorting.chatHere": "标签和文件夹在本机使用 {model} · 不会离开这台电脑",
  "setup.sorting.failed": "无法读取可用于整理的模型",
  "setup.sorting.here": "标签、文件夹和会议提示都在本机运行 · 免费 · 不离开这台电脑",
  "setup.sorting.noChoice": "还没有模型",
  "setup.sorting.none": "还没有可以整理的模型。请先设置你的 AI。",
  "setup.sorting.sendsWhenOn":
    "开启自动打标签后，新文档会生成建议，由你确认，关联文件夹里的新文件也一样。{service} 会收到文档名称、文件类型、页数和开头的一段文字（最多约 1,500 个汉字或 6,000 个英文字符），以及演示文稿的幻灯片标题或工作簿的工作表名称。它还会收到文档类别、你的标签和文件夹的名称及描述。不是专门用来整理的 AI 模型，还会收到你的界面语言。已有文档可以在需要时手动整理。",
  "setup.sorting.uses": "标签、文件夹和会议提示都使用这个模型",
  "setup.step.useThis": "使用这个",
} satisfies Record<keyof typeof english, string>;
