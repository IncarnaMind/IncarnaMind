import type { messages as english } from "../../en/error/document";

export const messages = {
  "error.document.fileCantOpen": "无法打开这个文档的文件。",
  "error.document.fileGone": "这个文档的文件已不在原处，无法读取。",
  "error.document.fileHeld": "另一个应用正在使用“{name}”。请在那里关闭它或稍等片刻，然后重试。",
  "error.document.fileMissing": "找不到这个文档的文件。",
  "error.document.fileUnavailable": "暂时无法访问这个文档的文件。",
  "error.document.gone": "这个文档已不存在。",
  "error.document.idRequired": "需要文档 ID。",
  "error.document.nameEmpty": "文档名称不能为空。",
  "error.document.nameTooLong": "文档名称不能超过 {max} 个字符。",
  "error.document.noHiddenSheets": "这个工作簿没有未读取的隐藏工作表。",
  "error.document.noSuchPicture": "文档中没有这张图片。",
  "error.document.notCitedChoice": "是否将文档作为引用来源只能是 true 或 false。",
  "error.document.notFailed": "只有处理失败的文档才能重试。",
  "error.document.notFound": "找不到这个文档。",
  "error.document.notLocked": "这个 PDF 没有加密，不用密码就能打开。",
  "error.document.notNewVersion": "这个文件不能作为该文档的新版本。",
  "error.document.notPdf": "只有 PDF 可以用密码打开。",
  "error.document.olderGone": "旧文件已不在原处，因此保留新版本。",
  "error.document.passwordMissing": "输入这个 PDF 的密码才能打开它。",
  "error.document.readHiddenSheets": "readHiddenSheets 必须是 true 或 false。",
} satisfies Record<keyof typeof english, string>;
