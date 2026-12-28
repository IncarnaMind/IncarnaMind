import type { Language } from "../core/language";

/**
 * How comments about a check were worded before they were written for whoever gets the file
 * (#5017), and while they named where the check had looked. Word files saved then still hold them,
 * so they are still taken for our own.
 */
export const EARLIER_COMMENT_WORDS: Readonly<Record<Language, readonly string[]>> = {
  en: [
    "Contradicted by your Documents.",
    "Contradicted: your Documents give {shown}, and the sentence says {stated}.",
    "Needs re-check: your Library has changed since this was checked.",
    "Needs re-check: what stands above it has changed since it was checked.",
    "Needs re-check: it rests on a Document outside the Folders the agent reads.",
    "Not found in “{scope}”.",
    "Not found in “{scope}” or {count} more.",
    "Not found: I didn’t find this in “{scope}”.",
    "Not found: I didn’t find this in “{scope}” or {count} more.",
    "Unsupported by your Documents.",
    "Unsupported: only your own working file says this.",
    "Unsupported: your Citation supports {covered}, not the parts about {uncovered}.",
    "Unsupported: your Citations support {covered}, not the parts about {uncovered}.",
    "Unsupported: your Documents say something different (“{quote}”, {source})",
    "Unsupported: your Documents support {covered}, not the parts about {uncovered} (“{quote}”, {source})",
  ],
  "zh-CN": [
    "未找到：未在“{scope}”中找到。",
    "未找到：未在“{scope}”等 {count} 项中找到。",
    "需重新核对：核对之后，资料库有了变动。",
    "需重新核对：核对之后，它上方的内容改过了。",
    "需重新核对：它依据的文档不在智能体能读取的文件夹里。",
    "无依据：只有你自己的工作文件这样写。",
    "无依据：你的文档支持{covered}，但不支持{uncovered}的部分（“{quote}”，{source}）",
    "无依据：你的文档里是另一种说法（“{quote}”，{source}）",
  ],
};
