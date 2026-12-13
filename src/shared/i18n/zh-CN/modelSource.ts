import type { messages as english } from "../en/modelSource";

export const messages = {
  "modelSource.auto": "自动",
  "modelSource.copy": "IncarnaMind 的副本",
  "modelSource.details": "详情",
  "modelSource.failed": "{source}：{message}",
  "modelSource.github": "GitHub",
  "modelSource.hfMirror": "hf-mirror.com",
  "modelSource.huggingface": "Hugging Face",
  "modelSource.label": "下载来源：",
  "modelSource.modelscope": "魔搭社区",
  "modelSource.tryAgain": "重试",
} satisfies Record<keyof typeof english, string>;
