import { hasSearchScope } from "../../shared/searchScope";
import type { SearchScope } from "../api";
import type { AgentAccessDeps } from "./access";

export type ConversationScopeNotice =
  | { readonly kind: "all"; readonly language: "en" | "zh-CN" }
  | { readonly kind: "walled"; readonly label: string; readonly language: "en" | "zh-CN" }
  | { readonly kind: "narrow"; readonly label: string; readonly language: "en" | "zh-CN" };

/**
 * Single short scope line placed at the head of the top `INDEX.txt` (#4392), so the AI knows when
 * only a narrowed scope is laid out and can tell the User to widen it in the Note's box.
 */
export function formatConversationScopeLine(notice: ConversationScopeNotice): string {
  if (notice.language === "zh-CN") {
    if (notice.kind === "all") {
      return "当前范围：全部文档（已共享给此程序的全部文档和其他笔记均列在此处）。";
    }
    if (notice.kind === "walled") {
      return `当前范围：${notice.label}（仅在本文件夹内工作；这里只列出该文件夹的文件）。`;
    }
    return `当前范围：${notice.label}（这里只列出该范围的文件；用户可在笔记输入框中扩大范围）。`;
  }
  if (notice.kind === "all") {
    return "Scope: All Documents (every Document and other Note shared with this program is laid out here).";
  }
  if (notice.kind === "walled") {
    return `Scope: ${notice.label} (kept inside this Folder; only its files are laid out here).`;
  }
  return `Scope: ${notice.label} (only these files are laid out here; the User can widen the scope in the Note’s box).`;
}

/** Reminder placed near the top of `INDEX.txt` only when some Document is not ready or not shared (#4392). */
export const UNAVAILABLE_DOCUMENTS_INDEX_LINE =
  "Some Documents are not ready yet or not shared; say so when the request is about them.";

/** Returns the unavailable-documents reminder line for `INDEX.txt`, or null when all Documents are available. */
export function unavailableDocumentsIndexLine(input: {
  readonly notSharedCount: number;
  readonly unready: readonly unknown[];
  readonly ownTranscript?: { readonly ready: boolean } | null;
  readonly folders?: readonly { readonly notReady: number }[];
}): string | null {
  return input.notSharedCount > 0 ||
    input.unready.length > 0 ||
    input.ownTranscript?.ready === false ||
    (input.folders?.some((folder) => folder.notReady > 0) ?? false)
    ? UNAVAILABLE_DOCUMENTS_INDEX_LINE
    : null;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Names a Note conversation's effective Search scope for the head of `INDEX.txt` (#4392). */
export function describeConversationScope(
  scope: SearchScope,
  walledFolderId: string | null,
  deps: Pick<AgentAccessDeps, "language" | "folders" | "liveDocuments">,
): ConversationScopeNotice {
  const language: "en" | "zh-CN" = deps.language() === "zh-CN" ? "zh-CN" : "en";
  if (!hasSearchScope(scope)) return { kind: "all", language };
  const folderById = new Map(deps.folders().map((each) => [each.id, each.name]));
  const docById = new Map(deps.liveDocuments().map((each) => [each.id, each.name]));
  const total = scope.folderIds.length + scope.tagIds.length + scope.documentIds.length;
  const isWalled = walledFolderId !== null && total === 1 && scope.folderIds[0] === walledFolderId;
  let label: string;
  if (scope.tagIds.length > 0) {
    label = language === "zh-CN" ? "这篇笔记的搜索范围" : "this note’s Search scope";
  } else if (total === 1) {
    if (scope.folderIds[0]) {
      const name = folderById.get(scope.folderIds[0]);
      label =
        language === "zh-CN"
          ? name
            ? `文件夹“${name}”`
            : "已删除的文件夹"
          : name
            ? `Folder “${name}”`
            : "Deleted Folder";
    } else {
      const name = scope.documentIds[0] ? docById.get(scope.documentIds[0]) : undefined;
      label =
        language === "zh-CN"
          ? name
            ? `文档“${name}”`
            : "已删除的文档"
          : name
            ? `Document “${name}”`
            : "Deleted Document";
    }
  } else if (scope.folderIds.length === 0) {
    label =
      language === "zh-CN"
        ? `${scope.documentIds.length} 个文档`
        : `${scope.documentIds.length} Documents`;
  } else {
    label = language === "zh-CN" ? `已选 ${total} 项` : `${total} selected`;
  }
  return { kind: isWalled ? "walled" : "narrow", label, language };
}
