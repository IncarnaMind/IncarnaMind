import type { messages as english } from "../../en/error/provider";

export const messages = {
  "error.provider.embeddingLocalMode": "云端模型不可用：已开启“所有内容都留在这台电脑上”。",
  "error.provider.embeddingModelMissing": "输入搜索模型名称。",
  "error.provider.embeddingsOff": "按含义搜索已关闭：请在“设置 › AI”中开启。",
  "error.provider.fieldInvalid": "“{value}”不能用于这个服务的地址。",
  "error.provider.fieldMissing": "这个服务的地址需要一个值，请先填写。",
  "error.provider.keyCharacter": "密钥里有一个不该有的字符（{character}）。重新粘贴密钥。",
  "error.provider.keyMissing": "输入 {provider} 的 API 密钥。",
  "error.provider.modelMissing": "输入模型名称。",
  "error.provider.notePicksRequest": "无法读取这份笔记模型列表。",
  "error.provider.ollamaCantOpen": "无法从这里打开 Ollama。请到 ollama.com 下载。",
  "error.provider.ollamaCloud": "{model} 在 ollama.com 上运行，不在本机。请选择本地模型。",
  "error.provider.ollamaNotRunning": "Ollama 没有在这台电脑上运行。",
  "error.provider.openrouterCapabilities":
    "OpenRouter 未能确认有服务支持本次请求的工具和回复格式。请重试或选择其他 AI 模型。",
  "error.provider.removed": "这个服务已移除。",
  "error.provider.rerankLocalMode": "云端模型不可用：已开启“所有内容都留在这台电脑上”。",
  "error.provider.rerankModelMissing": "输入用于排序结果的模型名称。",
  "error.provider.unknown": "无法识别服务商“{provider}”。",
  "error.provider.urlExtras": "API 地址不能包含用户名、密码、查询参数或片段。密钥请填在密钥栏。",
  "error.provider.urlInvalid": "“{url}”不是有效的 API 地址。",
  "error.provider.urlMissing": "输入 API 地址。",
  "error.provider.urlScheme": "API 地址必须以 http:// 或 https:// 开头。",
} satisfies Record<keyof typeof english, string>;
