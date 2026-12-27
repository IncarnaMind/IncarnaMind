import { useContext, useEffect, useState } from "react";
import type * as Y from "yjs";
import type { ClaimCheckAttributes, PictureNotRead } from "../../../core/api";
import { MetaLine } from "../components/MetaLine";
import { UnreadFilesLine } from "../components/UnreadFilesLine";
import { core } from "../core";
import { logCaught } from "../errorLog";
import { useT } from "../i18n";
import { documentsNotSearched, useNotReadLine } from "../scopeDocuments";
import { useAppStore } from "../store";
import { useUnreadOf } from "../unreadFiles";
import { MindIdContext } from "./mindContext";
import { QuoteLink } from "./QuoteLink";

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

function usePictureNotRead(targetId: string, checkId: string): PictureNotRead | null {
  const [found, setFound] = useState<PictureNotRead | null>(null);
  useEffect(() => {
    setFound(null);
    let current = true;
    core.pictureNotRead({ targetId, checkId }).then(
      (picture) => {
        if (current) setFound(picture);
      },
      (error: unknown) => logCaught(error),
    );
    return () => {
      current = false;
    };
  }, [targetId, checkId]);
  return found;
}

/** A large picture in a Document the check was given, which no check reads and may hold the answer (#5038). */
function ClaimPictureNotRead({ targetId, checkId }: { targetId: string; checkId: string }) {
  const t = useT();
  const picture = usePictureNotRead(targetId, checkId);
  const openDocument = useAppStore((state) => state.openDocument);
  if (!picture) return null;
  const { documentId, name, kind, page, words } = picture;
  return (
    <MetaLine
      data-testid="claim-picture-not-read"
      className="claim-quote-where"
      parts={[
        page === null
          ? t("claim.pictureNotRead", { name })
          : t("claim.pictureNotRead.at", {
              name,
              place: t(kind === "pptx" ? "location.slide.one" : "location.page", { range: page }),
            }),
        <QuoteLink
          key="open"
          testId="claim-picture-open"
          onClick={() =>
            void openDocument({
              documentId,
              ...(page === null ? { quote: words } : { pageFrom: page }),
            })
          }
        >
          {t("sources.open")}
        </QuoteLink>,
      ]}
    />
  );
}

/**
 * Under a result that found nothing, the files its check couldn't read, any of which may hold the
 * answer: each with why and what to do, as the Check button's card lists them (#5038).
 */
export function ClaimLeftUnread({ doc, check }: { doc: Y.Doc; check: ClaimCheckAttributes }) {
  const targetId = useContext(MindIdContext);
  const files = useUnreadOf(doc, check.request);
  const named = new Set(files.map((file) => file.documentId));
  return (
    <>
      {!documentsNotSearched(check.scope).every((id) => named.has(id)) && (
        <ClaimNotSearched check={check} />
      )}
      <UnreadFilesLine files={files} testId="claim-unread" className="claim-unread" />
      {targetId && <ClaimPictureNotRead targetId={targetId} checkId={check.id} />}
    </>
  );
}
