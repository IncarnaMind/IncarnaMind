import type * as Y from "yjs";
import type { ClaimCheckAttributes } from "../../../core/api";
import { UnreadFilesLine } from "../components/UnreadFilesLine";
import { documentsNotSearched, useNotReadLine } from "../scopeDocuments";
import { useUnreadOf } from "../unreadFiles";

/** The chosen Documents a check couldn't search, in a line under where it looked (#4292). */
export function ClaimNotSearched({ check }: { check: ClaimCheckAttributes }) {
  const line = useNotReadLine(check.scope);
  return (
    line && (
      <p data-testid="claim-not-read" className="citation-card-note">
        {line}
      </p>
    )
  );
}

/**
 * Under a result that found nothing, the files its check couldn't read, any of which may hold the
 * answer: each with why and what to do, as the Check button's card lists them (#5038).
 */
export function ClaimLeftUnread({ doc, check }: { doc: Y.Doc; check: ClaimCheckAttributes }) {
  const files = useUnreadOf(doc, check.request);
  const named = new Set(files.map((file) => file.documentId));
  return (
    <>
      {!documentsNotSearched(check.scope).every((id) => named.has(id)) && (
        <ClaimNotSearched check={check} />
      )}
      <UnreadFilesLine files={files} testId="claim-unread" className="claim-unread" />
    </>
  );
}
