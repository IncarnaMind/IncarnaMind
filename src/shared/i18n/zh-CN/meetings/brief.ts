import type { messages as english } from "../../en/meetings/brief";

export const messages = {
  "meetings.brief.allowAi": "在“设置 › 隐私”中允许你的 AI 以准备问题",
  "meetings.brief.chooseAi": "在“设置 › 会议”中选择用于会议的 AI 以准备问题",
  "meetings.brief.clientDisclosure":
    "将会议标题、获准使用的过往会议摘录，以及与笔记关联、位于当前文件夹或所选搜索范围内的文档摘录发送给 {service}。费用由已连接的 AI 账户结算。",
  "meetings.brief.disclosure":
    "将会议标题、与相同参会人上次会议的相关摘录，以及与笔记关联、位于当前文件夹或所选搜索范围内的文档摘录发送给 {service}。",
  "meetings.brief.dismiss": "关闭会前简报",
  "meetings.brief.dismissQuestions": "收起这些问题",
  "meetings.brief.inInvite": "会议标题中提到的文档",
  "meetings.brief.keep": "保留到笔记",
  "meetings.brief.keepQuestions": "只将问题保留到笔记",
  "meetings.brief.lastTime": "上次与这些人开会",
  "meetings.brief.localDisclosure": "在这台电脑上使用会议标题、与相同参会人的过往会议和相关文档。",
  "meetings.brief.needsAi": "准备问题需要能读取会议资料的 AI",
  "meetings.brief.noAnswer": "这次会议的资料中没有找到答案。",
  "meetings.brief.nothing": "没有可用于准备简报的会议资料。",
  "meetings.brief.prepare": "用 {service} 准备简报",
  "meetings.brief.questions": "对方可能会问",
  "meetings.brief.readInvite": "查找会议资料",
  "meetings.brief.sending": "正在准备会前简报…",
  "meetings.brief.settingsMeetings": "设置 › 会议",
  "meetings.brief.settingsPrivacy": "设置 › 隐私",
  "meetings.brief.title": "会前简报",
} satisfies Record<keyof typeof english, string>;
