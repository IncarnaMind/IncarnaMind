import type { messages as english } from "../../en/meetings/words";

export const messages = {
  "meetings.words.add": "添加",
  "meetings.words.body": "希望转写稿按你的写法写出的人名和术语。",
  "meetings.words.field": "添加要识别的词",
  "meetings.words.full": "最多 {count} 个词。移除一个后再添加。",
  "meetings.words.known": "“{word}”已在列表中。",
  "meetings.words.placeholder": "人名或术语",
  "meetings.words.remove": "移除“{word}”",
  "meetings.words.removed": "已从要识别的词中移除“{word}”",
  "meetings.words.rename": "重命名“{word}”",
  "meetings.words.renamed": "已将“{from}”重命名为“{to}”",
  "meetings.words.send": "发送给{provider}",
  "meetings.words.title": "要识别的词",
  "meetings.words.waiting":
    "{provider}目前只收到音频，没有收到这些词：你在开始发送这些词之前就选择了它。发送后，每场会议它还会收到你的名字、要识别的词、会议所在文件夹的名称，以及会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词。",
} satisfies Record<keyof typeof english, string>;
