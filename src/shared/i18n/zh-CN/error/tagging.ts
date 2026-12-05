import type { messages as english } from "../../en/error/tagging";

export const messages = {
  "error.tagging.cloudPaused": "云端打标签已暂停：已开启“所有内容都留在这台电脑上”。",
  "error.tagging.decisionAccountMissing": "填写 {provider} 的账户信息后才能用它整理。",
  "error.tagging.decisionKeyMissing": "添加你的 {provider} 密钥后才能用它整理。",
  "error.tagging.installModel": "在 Ollama 中安装 {model} 后重新分类，或手动选择模型。",
  "error.tagging.jevKeyUnreadable": "无法在这台设备上读取 Jev 密钥。",
  "error.tagging.jevNotSetUp": "尚未设置 Jev。",
  "error.tagging.needsMemory": "Clef-Flash 处理这个 PDF 需要更多内存。关闭其他模型后重试。",
  "error.tagging.needsPageImages": "这个扫描件需要 Clef-Flash。在 Ollama 中安装后重试。",
  "error.tagging.noModel": "先选择分类模型。",
  "error.tagging.place": "选择要用 AI 打标签的位置：一个文件夹，或“不在文件夹中”。",
  "error.tagging.startOllama": "启动 Ollama 后，才能使用本地自动分类。",
} satisfies Record<keyof typeof english, string>;
