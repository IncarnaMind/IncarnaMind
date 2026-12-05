import type { messages as english } from "../../en/error/details";

export const messages = {
  "error.details": "详情",
  "error.details.internal": "IncarnaMind 内部出了问题。",
  "error.details.todo": "请重试；如果仍然出错，请重启 IncarnaMind。",
  "error.details.todo.busy": "请稍等片刻，然后重试。",
  "error.details.todo.corrupt": "请重启 IncarnaMind；如果仍然出错，请从备份恢复数据文件夹。",
  "error.details.todo.dataFolder":
    "请确认 IncarnaMind 的数据文件夹还在并且可以使用，然后重启 IncarnaMind。",
  "error.details.todo.diskError": "请检查磁盘是否已连接且工作正常，然后重试。",
  "error.details.todo.exists": "请换一个名称，然后重试。",
  "error.details.todo.fileBusy": "请先在另一个程序中关闭这个文件，然后重试。",
  "error.details.todo.full": "请先腾出一些磁盘空间，然后重试。",
  "error.details.todo.gone": "请确认它还在，然后重试。",
  "error.details.todo.nameTooLong": "请换一个更短的名称，然后重试。",
  "error.details.todo.notAllowed": "请确认 IncarnaMind 有权使用这个文件或文件夹，然后重试。",
  "error.details.todo.otherDevice": "请选择同一磁盘上的文件夹，然后重试。",
  "error.details.todo.stale": "请重启 IncarnaMind，然后重试。",
  "error.details.todo.tooBig": "请选择空间更大的文件夹，或换一个更小的文件，然后重试。",
  "error.details.todo.tooManyFiles": "请关闭一些程序或文件，然后重试。",
  "error.details.tried": "出错时，IncarnaMind 正在{doing}。",
  "error.details.tried.unknown": "出错时，IncarnaMind 正在执行你要求的操作。",
} satisfies Record<keyof typeof english, string>;
