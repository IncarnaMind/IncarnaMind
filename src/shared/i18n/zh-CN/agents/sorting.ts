import type { messages as english } from "../../en/agents/sorting";

export const messages = {
  "agents.sorting.invalid":
    "文档或可选项已更改。请重新列出待整理的文档，再使用当前可选的文件夹和标签。",
  "agents.sorting.invalidItem":
    "文档 {id} 的建议中 {field} 无效或已过期。请重新列出待整理的文档，再使用当前的 id、version、文件夹和标签。",
  "agents.sorting.left.one":
    "为免调用过长，你的 {total} 条建议中最后 1 条没有收下：请在下一次调用中重新发送。",
  "agents.sorting.left.other":
    "为免调用过长，你的 {total} 条建议中最后 {count} 条没有收下：请在下一次调用中重新发送这 {count} 条。",
  "agents.sorting.moreTags.one":
    "还有 1 个文档等待补充标签，整理尚未完成。请再次调用 list_sorting，在 propose_sorting 中只传 documentId、version 和 tagIds，绝对不要传 folderId 或 newFolder（无匹配标签可跳过）。",
  "agents.sorting.moreTags.other":
    "还有 {count} 个文档等待补充标签，整理尚未完成。请再次调用 list_sorting 获取下一批，在 propose_sorting 中仅为匹配列表标签的文档传 documentId、version 和 tagIds，绝对不要传 folderId 或 newFolder。",
  "agents.sorting.moreWaiting.one":
    "还有 1 个文档等待整理。请再次调用 list_sorting 查看下一批文档；合适的请通过 folderId 复用已列出的文件夹，都不合适再新建文件夹。",
  "agents.sorting.moreWaiting.other":
    "还有 {count} 个文档等待整理。请再次调用 list_sorting 查看下一批文档；合适的请通过 folderId 复用已列出的文件夹，至少 3 个文档同属全新领域时再新建文件夹。",
  "agents.sorting.moreWaitingWithTags.one":
    "还有 1 个文档等待整理（另有 {tags} 个文档随后需要补充标签）。请再次调用 list_sorting 查看下一批文档；合适的请通过 folderId 复用已列出的文件夹，都不合适再新建文件夹。",
  "agents.sorting.moreWaitingWithTags.other":
    "还有 {count} 个文档等待整理（另有 {tags} 个文档随后需要补充标签）。请再次调用 list_sorting 查看下一批文档；合适的请通过 folderId 复用已列出的文件夹，至少 3 个文档同属全新领域时再新建文件夹。",
  "agents.sorting.shareTags": "允许共享标签名称",
  "agents.sorting.tagConsent": "允许将这些文档的标签名称发送给 {agent} 使用的 AI 模型吗？",
  "agents.sorting.tagsOnlyNote":
    "这些文档已有建议文件夹，只需补充标签。在 propose_sorting 中仅为匹配列表标签的文档发送 documentId、version 和 tagIds，不要发送 folderId 或 newFolder。",
} satisfies Record<keyof typeof english, string>;
