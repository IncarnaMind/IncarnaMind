import type { messages as english } from "../../en/meetings/transcript";

export const messages = {
  "meetings.transcript.behind": "实时转写跟不上，停止录制后会补全。",
  "meetings.transcript.behindPaused": "尚未全部转写，停止录制后会补全。",
  "meetings.transcript.downloadFailed": "无法下载语音模型：{message}",
  "meetings.transcript.downloadFailed.everySource": "未能从任何来源下载语音模型",
  "meetings.transcript.downloading": "录制中，语音模型已下载 {percent}%，共 {size}",
  "meetings.transcript.downloadingPaused": "已暂停，语音模型已下载 {percent}%，共 {size}",
  "meetings.transcript.empty": "没有可转写的内容，未保存转写稿。",
  "meetings.transcript.engineStopped": "转写已停止，仍在录制。重试会从录音补全漏掉的部分。",
  "meetings.transcript.engineStoppedEnded": "转写已停止，录制已结束。",
  "meetings.transcript.engineStoppedNoAudio": "转写已停止，录制已结束且未保留录音。",
  "meetings.transcript.engineStoppedPaused": "转写已停止，录制已暂停。重试会从录音补全漏掉的部分。",
  "meetings.transcript.finishing": "正在完成转写稿…",
  "meetings.transcript.finishingDownload":
    "正在完成转写稿：正在下载语音模型（{percent}%，共 {size}）…",
  "meetings.transcript.inNote": "{meeting} · 转写稿",
  "meetings.transcript.inNoteAt": "{meeting} · 转写稿 {time}",
  "meetings.transcript.name": "转写稿 · {meeting}",
  "meetings.transcript.nameAlone": "转写稿",
  "meetings.transcript.notSaved": "未保存转写稿：尚未选择新文件的保存位置。",
  "meetings.transcript.open": "打开转写稿",
  "meetings.transcript.retry": "重试",
  "meetings.transcript.save": "保存",
  "meetings.transcript.saveFailed": "无法保存转写稿：{message}",
  "meetings.transcript.saved": "转写稿已保存",
  "meetings.transcript.separating": "正在区分发言人…",
  "meetings.transcript.speakersFailed": "转写稿已保存，但未能区分发言人。",
  "meetings.transcript.starting": "正在启动实时转写…",
  "meetings.transcript.stoppedBeforeEnd":
    "转写中途停止，录制已结束且保留了录音。重试会补全漏掉的部分。",
  "meetings.transcript.stoppedBeforeEndDayAfter":
    "转写中途停止，录制已结束，录音保留一天。重试会补全漏掉的部分。",
  "meetings.transcript.stoppedBeforeEndToday":
    "转写中途停止，录制已结束，录音保留到今天 {time}。重试会补全漏掉的部分。",
  "meetings.transcript.stoppedBeforeEndTomorrow":
    "转写中途停止，录制已结束，录音保留到明天 {time}。重试会补全漏掉的部分。",
  "meetings.transcript.stoppedBeforeEndUntil":
    "转写中途停止，录制已结束，录音保留到 {time}。重试会补全漏掉的部分。",
} satisfies Record<keyof typeof english, string>;
