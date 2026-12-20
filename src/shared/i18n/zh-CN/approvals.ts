import type { messages as english } from "../en/approvals";

export const messages = {
  "approvals.answer.waiting": "等待你的批准",
  "approvals.call.allowed": "经你批准，已调用 {connector}：{tool}",
  "approvals.call.denied": "未允许：{connector}：{tool}",
  "approvals.call.notSent": "未发送",
  "approvals.call.waiting": "等待你的批准：{connector}：{tool}",
  "approvals.card.allowOnce": "允许一次",
  "approvals.card.alwaysAllow": "始终允许",
  "approvals.card.alwaysAllowHint": "今后运行 {tool} 时不再询问 · 可在“设置 › 批准”中恢复默认",
  "approvals.card.arguments": "将发送",
  "approvals.card.changes":
    "这个工具可能会修改 {connector} 中的内容。在你选择之前不会发送任何内容。",
  "approvals.card.deny": "拒绝",
  "approvals.card.noArguments": "没有参数。",
  "approvals.card.readOnly": "{connector} 声明这个工具只读取内容。你设置了每次询问。",
  "approvals.card.title": "{connector} 想要运行 {tool}",
  "approvals.thirdParty.conversation.checkedDocument":
    "会先问你：这个对话里有正在核对的文档中的文字。",
  "approvals.thirdParty.conversation.imported": "会先问你：这个对话里有导入的文字。",
  "approvals.thirdParty.conversation.outsideAgent": "会先问你：这个对话里有已连接智能体写的文字。",
  "approvals.thirdParty.conversation.sharedScreen":
    "这个对话里有来自共享屏幕的文字，所以会先问你。",
  "approvals.thirdParty.conversation.transcript":
    "这个对话里有来自会议转写稿的文字，所以会先问你。",
  "approvals.thirdParty.conversation.webPage": "会先问你：这个对话里有来自网页的文字。",
  "approvals.thirdParty.mind.checkedDocument": "会先问你：这篇笔记里有正在核对的文档中的文字。",
  "approvals.thirdParty.mind.imported": "会先问你：这篇笔记里有导入的文字。",
  "approvals.thirdParty.mind.outsideAgent": "会先问你：这篇笔记里有已连接智能体写的文字。",
  "approvals.thirdParty.mind.sharedScreen": "这篇笔记里有来自共享屏幕的文字，所以会先问你。",
  "approvals.thirdParty.mind.transcript": "这篇笔记里有来自会议转录稿的文字，所以会先问你。",
  "approvals.thirdParty.mind.webPage": "会先问你：这篇笔记里有来自网页的文字。",
  "approvals.thirdParty.read.checkedDocument": "会先问你：这条回答读过正在核对的文档。",
  "approvals.thirdParty.read.imported": "会先问你：这条回答读过含有导入文字的笔记。",
  "approvals.thirdParty.read.outsideAgent":
    "会先问你：这条回答读过一篇笔记，里面有已连接智能体写的文字。",
  "approvals.thirdParty.read.sharedScreen": "这条回答读过共享屏幕，所以会先问你。",
  "approvals.thirdParty.read.transcript": "这条回答读过会议中别人说的话，所以会先问你。",
  "approvals.thirdParty.read.webPage": "会先问你：这条回答读过网页。",
} satisfies Record<keyof typeof english, string>;
