import type { messages as english } from "../../en/meetings/template";

export const messages = {
  "meetings.template.addHeadings": "这份纪要还没有小标题。可以在下方填写想重复使用的章节。",
  "meetings.template.chip": "模板",
  "meetings.template.command": "会议模板：{name}",
  "meetings.template.draftWhen": "整理同类会议纪要时，使用以下章节。",
  "meetings.template.fillAgain": "重新补全",
  "meetings.template.importOther": "请选择会议模板的文件夹或压缩包。",
  "meetings.template.interview": "用户访谈",
  "meetings.template.none": "无",
  "meetings.template.reviewHeadings": "核对要保留的小标题，再给模板起个名字。",
  "meetings.template.sales": "销售电话",
  "meetings.template.saveAs": "存为会议模板…",
  "meetings.template.sectionGuidance":
    "按以下顺序整理。会上谈到的内容才写入对应章节，决定和承诺都要引用原话。",
  "meetings.template.selection": "模板：{name}",
  "meetings.template.team": "团队会议",
  "meetings.template.title": "模板：为这类会议添加专门的帮助",
} satisfies Record<keyof typeof english, string>;
