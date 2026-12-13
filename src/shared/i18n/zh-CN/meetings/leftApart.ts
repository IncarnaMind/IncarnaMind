import type { messages as english } from "../../en/meetings/leftApart";

export const messages = {
  "meetings.leftApart.one": "1 场会议未与转写稿合并：笔记和转写稿所在的文件夹都只在本文件夹内工作",
  "meetings.leftApart.other":
    "{count} 场会议未与转写稿合并：笔记和转写稿所在的文件夹都只在本文件夹内工作",
  "meetings.leftApart.show": "查看",
} satisfies Record<keyof typeof english, string>;
