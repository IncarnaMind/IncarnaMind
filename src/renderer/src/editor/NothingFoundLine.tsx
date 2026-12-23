import type { ReactNode } from "react";
import type { ClaimCheckAttributes } from "../../../core/api";
import { MetaLine } from "../components/MetaLine";
import { useT } from "../i18n";
import type { useScopeName } from "../scopeDocuments";
import { useAppStore } from "../store";

/** Where a check found no Passage: its scope, and the Note's own Transcript when it was searched (#5036). */
export function NothingFoundLine({
  mindId,
  check,
  looked,
  read,
  searchAll,
}: {
  mindId: string | null;
  check: ClaimCheckAttributes;
  looked: ReturnType<typeof useScopeName>;
  read: { pages: number; of: number } | null;
  searchAll: ReactNode;
}) {
  const t = useT();
  const inTranscript = useAppStore(
    ({ documents }) =>
      mindId !== null &&
      check.versions.some((version) =>
        documents.some((each) => each.id === version.documentId && each.meetingMindId === mindId),
      ),
  );
  const scope = looked?.name ?? t("composer.scope.all");
  const where = inTranscript ? "claim.noPassage.transcript" : "claim.noPassage";
  return (
    <MetaLine
      data-testid="claim-nothing"
      className="claim-card-none"
      parts={[
        read
          ? t(
              read.pages === read.of
                ? "claim.readAll.notFound"
                : read.of === 1
                  ? "claim.readSome.notFound.one"
                  : "claim.readSome.notFound",
              { scope, pages: read.pages, of: read.of },
            )
          : looked && looked.more > 0
            ? t(`${where}.more`, { scope, count: looked.more, total: looked.more + 1 })
            : t(where, { scope }),
        searchAll,
      ]}
    />
  );
}
