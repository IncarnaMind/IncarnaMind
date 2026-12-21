import type { messages as english } from "../en/verify";

export const messages = {
  "verify.finding": "正在查找要核对的句子…",
  "verify.formulas.cell": "{cell}：保存的是 {saved}，重新计算为 {worked}",
  "verify.formulas.checked": "已重新计算 {count} 个公式",
  "verify.formulas.checked.one": "已重新计算 1 个公式",
  "verify.formulas.differ": "{count} 个保存的结果不一致",
  "verify.formulas.differ.one": "1 个保存的结果不一致",
  "verify.formulas.next": "前往 {cell}",
  "verify.formulas.noneDiffer": "结果都一致",
  "verify.formulas.unchecked": "{count} 个无法在这里计算",
  "verify.formulas.unchecked.one": "1 个无法在这里计算",
  "verify.formulas.unsaved": "{count} 个没有保存的结果可比对",
  "verify.formulas.unsaved.one": "1 个没有保存的结果可比对",
  "verify.from": "来自 {name}",
  "verify.from.title": "这段文字出自他人之手。在旁边打开 {name}",
  "verify.handed.mindTitle": "核对第 {version} 版：{name}",
  "verify.mindTitle": "核对：{name}",
  "verify.noDocuments.all": "没有可核对的文档：请先添加文档。",
  "verify.noDocuments.folder": "没有可核对的文档：请在这个文件夹中添加文档。",
  "verify.refused.no-text": "这个文件没有可核对的文字；如果是扫描件，说明无法识别。",
  "verify.refused.password-protected": "这个文件需要密码，无法读取。",
  "verify.refused.range": "工作簿里没有这个工作表或区域。区域写成 B2:M40 这样。",
  "verify.refused.tooMany":
    "这个工作簿有 {typed} 个手动输入的数字，一次最多核对 {most} 个。请核对小一些的工作簿。",
  "verify.refused.tooManyItems":
    "这个工作簿有 {typed} 项可核对的内容，一次最多核对 {most} 项。请核对小一些的工作簿。",
  "verify.refused.unreadable": "无法读取这个文件。",
  "verify.slide": "第 {n} 张幻灯片",
  "verify.tryAgain": "重试",
} satisfies Record<keyof typeof english, string>;
