import type { messages as english } from "../../en/meetings/line";

export const messages = {
  "meetings.line.chooseAgain": "重新选择",
  "meetings.line.cloudCap": "正在这台电脑上转写（{time} 时已达到每月上限）",
  "meetings.line.cloudCredit": "{provider}提示此账户余额不足，正在这台电脑上转写。",
  "meetings.line.cloudDropped": "正在这台电脑上转写（{provider}在 {time} 断开）",
  "meetings.line.cloudLocalMode": "正在这台电脑上转写：已开启“所有内容都留在这台电脑上”。",
  "meetings.line.cloudMoved": "正在这台电脑上转写：{provider}密钥现在属于其他区域。",
  "meetings.line.cloudRefused": "{provider}不接受这个密钥，正在这台电脑上转写。",
  "meetings.line.cloudRefusedRegion":
    "{provider}拒绝了这个密钥（有误、已过期或属于其他区域）。正在这台电脑上转写。",
  "meetings.line.gapClosed": "{time} 处有 {missed}没有录到：IncarnaMind 当时已关闭。",
  "meetings.line.gapSleep": "{time} 处有 {missed}没有录到：电脑当时处于睡眠状态。",
  "meetings.line.interrupted": "录制时 IncarnaMind 关闭了。{time} 之前的录音都已保存。",
  "meetings.line.microphoneDenied": "IncarnaMind 没有使用麦克风的权限。",
  "meetings.line.microphoneEnded": "麦克风已断开，也无法打开其他麦克风。",
  "meetings.line.microphoneSilent": "15 秒没有麦克风声音：可能已静音，或选错了麦克风。",
  "meetings.line.microphoneUnavailable": "找不到麦克风。",
  "meetings.line.openSettings.mac": "打开系统设置",
  "meetings.line.openSettings.other": "打开设置",
  "meetings.line.resume": "继续录制",
  "meetings.line.saveFailed.denied":
    "IncarnaMind 无法写入数据文件夹：音频不会保存，转写稿照常继续。",
  "meetings.line.saveFailed.error": "音频暂时没有保存，转写稿照常继续，IncarnaMind 会继续尝试。",
  "meetings.line.saveFailed.full": "磁盘已满：腾出空间前音频不会保存，转写稿照常继续。",
  "meetings.line.systemDenied": "只录到了麦克风：没有录制电脑声音的权限。",
  "meetings.line.systemEnded": "电脑声音已中断，仍在录制你的麦克风。",
  "meetings.line.systemSilent": "一分钟没有电脑声音：录制电脑声音可能被禁止。",
  "meetings.line.systemUnavailable": "这台电脑只能录制你的麦克风。",
} satisfies Record<keyof typeof english, string>;
