import type { messages as english } from "../../en/meetings/mine";

export const messages = {
  "meetings.mine.empty": "这次会议你没有记笔记。",
  "meetings.mine.fillRedo": "请在笔记视图中重做补全",
  "meetings.mine.fillUndo": "请在笔记视图中撤销补全",
  "meetings.mine.redidHidden": "重做了笔记视图中的一处修改",
  "meetings.mine.undidHidden": "撤销了笔记视图中的一处修改",
} satisfies Record<keyof typeof english, string>;
