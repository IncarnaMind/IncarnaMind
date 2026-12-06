import type { messages as english } from "../en/scripts";

export const messages = {
  "scripts.alwaysRun.body": "没有沙盒时，脚本可以删除你的文件，并把数据发到网上。",
  "scripts.alwaysRun.bodySandboxed": "脚本在沙盒中运行，但仍能读取这台电脑上的一些文件。",
  "scripts.alwaysRun.bodySandboxed.details":
    "无法访问你的个人文件夹、IncarnaMind 的数据、其他应用的临时文件或其他磁盘，只能写入自己的工作文件夹，也不能访问互联网。",
  "scripts.alwaysRun.cancel": "取消",
  "scripts.alwaysRun.confirm": "始终运行 {skill} 的脚本",
  "scripts.alwaysRun.title": "始终运行 {skill} 的脚本？",
  "scripts.alwaysRun.trust": "只对你信任的技能这样做。可在“设置 › 批准”中恢复默认。",
  "scripts.call.args": "参数",
  "scripts.call.cantRun": "无法运行 {script}（{skill}）",
  "scripts.call.denied": "未允许：{script}（{skill}）",
  "scripts.call.details": "参数和输出",
  "scripts.call.diskUnmeasured": "无法测量 {script}（{skill}）的磁盘用量，已停止",
  "scripts.call.exited": "已运行 {script}（{skill}）：退出码 {code}",
  "scripts.call.missingPackage": "这个技能需要 Python 包“{package}”，IncarnaMind 未包含这个包。",
  "scripts.call.missingPackage.model":
    "{problem}在这台电脑上安装这个包也没有用：IncarnaMind 用自己的 Python 运行技能。",
  "scripts.call.running": "正在运行 {script}（{skill}）…",
  "scripts.call.stderr": "错误",
  "scripts.call.stderrTruncated": "已截断：只保留最后 {bytes} 字节。",
  "scripts.call.stdout": "输出",
  "scripts.call.stdoutTruncated": "已截断：只保留前 {bytes} 字节。",
  "scripts.call.stopped": "{script}（{skill}）已停止",
  "scripts.call.timedOut": "{script}（{skill}）运行超时，已停止",
  "scripts.call.waiting": "等待你的批准：{script}（{skill}）",
  "scripts.card.allowOnce": "允许一次",
  "scripts.card.alwaysRun": "始终运行",
  "scripts.card.alwaysRunHint": "今后直接运行 {skill} 的脚本，不再询问",
  "scripts.card.args": "参数",
  "scripts.card.deny": "拒绝",
  "scripts.card.noArgs": "没有参数。",
  "scripts.card.noSandbox": "没有沙盒：它可以读取、修改、删除你的文件，也能联网。",
  "scripts.card.sandboxed": "在沙盒中运行：不能联网，不能访问个人文件夹。",
  "scripts.card.sandboxed.details":
    "无法访问你的个人文件夹、IncarnaMind 的数据、其他应用的临时文件或其他磁盘，只能写入自己的工作文件夹，也不能访问互联网。",
  "scripts.card.script": "脚本",
  "scripts.card.skill": "技能",
  "scripts.card.title": "{skill} 想运行 {script}",
  "scripts.card.wouldRun": "它将运行",
  "scripts.settings.body": "没有沙盒：脚本在这台电脑上运行，每次运行前先问你。",
  "scripts.settings.bodySandboxed": "脚本在沙盒中运行，每次运行前先问你。",
  "scripts.settings.bodySandboxed.details":
    "无法访问你的个人文件夹、IncarnaMind 的数据、其他应用的临时文件或其他磁盘，只能写入自己的工作文件夹，也不能访问互联网。除非你为某个技能选择了“始终运行”，每次运行前都会先问你。",
  "scripts.settings.enabled": "允许技能运行它们的脚本",
  "scripts.settings.problem.sandboxMissing":
    "沙盒无法启动，整文件数据分析已关闭：请安装 {packages}，然后重启 IncarnaMind。",
  "scripts.settings.problem.sandboxStart":
    "这台电脑不允许 IncarnaMind 启动沙盒，整文件数据分析已关闭。",
  "scripts.settings.seconds": "秒",
  "scripts.settings.timeout": "脚本运行超过此时长即停止：",

  "scripts.settings.title": "技能脚本",
} satisfies Record<keyof typeof english, string>;
