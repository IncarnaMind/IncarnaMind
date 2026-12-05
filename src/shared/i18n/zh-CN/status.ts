import type { messages as english } from "../en/status";

export const messages = {
  "status.alreadyAdded.one": "1 个已存在",
  "status.alreadyAdded.other": "{count} 个已存在",
  "status.choose": "选择…",
  "status.downloadFailed": "搜索模型下载失败",
  "status.downloadFailed.everySource": "未能从任何来源下载搜索模型",
  "status.downloading": "搜索模型",
  "status.modelFailed": "搜索模型无法启动",
  "status.more": "+{count}",
  "status.more.label": "还有 {count} 项",
  "status.planLimit": "{plan} 订阅额度已用完",
  "status.planLimit.full": "{line}。打标签和整理会等额度恢复后自动继续。",
  "status.planLimit.unnamed": "订阅额度已用完",
  "status.planLimit.unnamed.until": "订阅额度已用完，{time} 恢复",
  "status.planLimit.until": "{plan} 订阅额度已用完，{time} 恢复",

  "status.processing.one": "正在处理 1 个文档…",
  "status.processing.other": "正在处理 {count} 个文档…",
  "status.rateLimited": "已达到速率上限 · {time} 继续",
  "status.readingPaused": "录制中，暂停读取文档",
  "status.readingPaused.full": "录制中暂停：会议结束后再读取文档。",
  "status.rebuilding": "正在重建搜索",
  "status.rerankDownloadFailed": "未能准备好搜索",
  "status.rerankDownloading": "正在准备搜索",
  "status.rerankDownloading.full":
    "正在准备搜索：{downloaded} / {total} MB。完成前，搜索结果保持原有顺序。",
  "status.rerankModelFailed": "未能准备好搜索",
  "status.retry": "重试",
  "status.savedOutside.one": "1 个网页未存入所选文件夹",
  "status.savedOutside.other": "{count} 个网页未存入所选文件夹",
  "status.scanModelDownloadFailed": "文字识别模型下载失败",
  "status.scanModelDownloading": "文字识别",
  "status.scanModelFailed": "文字识别模型无法启动",
  "status.scans.one": "正在识别 1 个扫描件…",
  "status.scans.other": "正在识别 {count} 个扫描件…",
  "status.scansWaiting.one": "正在识别 1 个扫描件，{waiting} 个排队中",
  "status.scansWaiting.other": "正在识别 {count} 个扫描件，{waiting} 个排队中",
  "status.searchError": "搜索无法使用 {provider}",
  "status.sends":
    "文档类别、你自己的标签的名称和描述，以及每个文档的名称、类型和开头部分的文字，都会发送到 {service}；如果模型不是专门用来整理的，还有你的界面语言。",
  "status.sends.onThisComputer":
    "文档类别、你自己的标签的名称和描述，以及每个文档的名称、类型和开头部分的文字，都留在这台电脑上；如果模型不是专门用来整理的，还有你的界面语言。",
  "status.sends.organize":
    "文件夹和你自己的标签的名称和描述、文档类别，以及每个文档的名称、目录和简短摘录，都会发送到 {service}。",
  "status.sends.organize.onThisComputer":
    "文件夹和你自己的标签的名称和描述、文档类别，以及每个文档的名称、目录和简短摘录，都留在这台电脑上。",
  "status.sends.organize.onThisComputer.scans":
    "文件夹和你自己的标签的名称和描述、文档类别，以及每个文档的名称、目录和简短摘录，都留在这台电脑上。包括扫描件的页面图片。",
  "status.sends.organize.scans":
    "文件夹和你自己的标签的名称和描述、文档类别，以及每个文档的名称、目录和简短摘录，都会发送到 {service}。包括扫描件的页面图片。",
  "status.sends.organize.text":
    "对于有文本的文档，文件夹和你自己的标签的名称和描述、文档类别，以及文档的名称、目录和简短摘录，都会发送到 {service}。",
  "status.sends.organize.text.onThisComputer":
    "对于有文本的文档，文件夹和你自己的标签的名称和描述、文档类别，以及文档的名称、目录和简短摘录，都留在这台电脑上。",
  "status.sends.scans":
    "扫描件的页面图片、文档名称和类型、文档类别，以及文件夹和你自己的标签的名称和描述，都会发送到 {service}。",
  "status.sends.scans.onThisComputer":
    "扫描件的页面图片、文档名称和类型、文档类别，以及文件夹和你自己的标签的名称和描述，都留在这台电脑上。",
  "status.sends.withScans": "{text}{scans}",
  "status.tagging.one": "正在为 1 个文档打标签…",
  "status.tagging.other": "正在为 {count} 个文档打标签…",
  "status.taggingFailed.full": "AI 模型未能打标签，可以重试。",
  "status.taggingFailed.offline": "无法连接 AI 模型。恢复联网后会继续打标签。",
  "status.taggingFailed.one": "1 个文档未能打标签",
  "status.taggingFailed.other": "{count} 个文档未能打标签",
  "status.taggingKeyRefused": "密钥被拒绝了",
  "status.taggingKeyRefused.full": "密钥被拒绝了：打标签和整理会等到你保存可用的密钥后继续。",
  "status.taggingPermission": "打标签需要你允许",
  "status.taggingRateLimited.full": "已达到速率上限：打标签将在 {time} 继续。",
  "status.taggingStopped": "已停止打标签",
  "status.taggingWaiting": "打标签需要 AI 模型",
  "status.taggingWith.one": "正在用 {service} 为 1 个文档打标签…",
  "status.taggingWith.other": "正在用 {service} 为 {count} 个文档打标签…",
} satisfies Record<keyof typeof english, string>;
