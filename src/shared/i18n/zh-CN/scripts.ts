import type { messages as english } from "../en/scripts";

export const messages = {
  "scripts.call.args": "参数",
  "scripts.call.cantRun": "无法运行 {script}（{skill}）",
  "scripts.call.denied": "未允许：{script}（{skill}）",
  "scripts.call.details": "参数和输出",
  "scripts.call.diskUnmeasured": "无法测量 {script}（{skill}）的磁盘用量，已停止",
  "scripts.call.exited": "已运行 {script}（{skill}）：退出码 {code}",
  "scripts.call.running": "正在运行 {script}（{skill}）…",
  "scripts.call.stderr": "错误",
  "scripts.call.stderrTruncated": "已截断：只保留最后 {bytes} 字节。",
  "scripts.call.stdout": "输出",
  "scripts.call.stdoutTruncated": "已截断：只保留前 {bytes} 字节。",
  "scripts.call.stopped": "{script}（{skill}）已停止",
  "scripts.call.timedOut": "{script}（{skill}）运行超时，已停止",
  "scripts.call.waiting": "等待你的批准：{script}（{skill}）",
  "scripts.card.noArgs": "没有参数。",
  "scripts.settings.problem.sandboxMissing":
    "沙盒无法启动，整文件数据分析已关闭：请安装 {packages}，然后重启 IncarnaMind。",
  "scripts.settings.problem.sandboxStart":
    "这台电脑不允许 IncarnaMind 启动沙盒，整文件数据分析已关闭。",
} satisfies Record<keyof typeof english, string>;
