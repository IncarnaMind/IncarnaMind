import type { Editor } from "@tiptap/core";
import { useMemo } from "react";
import { shownPage } from "../../../shared/linkedPages";
import { savedPageSource } from "../../../shared/webSource";
import { ProblemLine } from "../components/ProblemLine";
import { useLanguage, useT } from "../i18n";
import { useAppStore } from "../store";
import { useWebPages } from "../webPages";
import { folderOf } from "./LinkedPagesLine";
import { linkedPagesBetween, pagesNotAdded } from "./linkedPages";

/** What a sentence's card says of web pages: the saved one it quotes, and those it links to that the User hasn't added (#5152). */
export function ClaimWebPages({
  editor,
  mindId,
  sentence,
  evidence,
}: {
  editor: Editor;
  mindId: string | null;
  sentence: { from: number; to: number };
  evidence: { documentId: string | null; contentHash?: string | null } | null | undefined;
}) {
  const t = useT();
  const language = useLanguage();
  const documents = useAppStore((state) => state.documents);
  const folderId = useAppStore((state) => folderOf(state, mindId));
  const { doc } = editor.state;
  const { from, to } = sentence;
  const missing = useMemo(
    () => pagesNotAdded(linkedPagesBetween(doc, from, to), documents),
    [doc, from, to, documents],
  );
  const quoted = evidence && documents.find((each) => each.id === evidence.documentId)?.web;
  const savedFrom = quoted && {
    address: quoted.address,
    savedAt:
      quoted.versions.find((each) => each.contentHash === evidence.contentHash)?.fetchedAt ??
      quoted.fetchedAt,
  };
  return (
    <>
      {savedFrom && (
        <p
          data-testid="claim-web-source"
          className="citation-card-source whitespace-normal"
          title={savedPageSource(savedFrom, language, t, { compact: false })}
        >
          {savedPageSource(savedFrom, language, t, { compact: true })}
        </p>
      )}
      {missing.length > 0 && (
        <ProblemLine
          role="status"
          testId="claim-linked-pages"
          action={{
            label: t("checks.linkedPages.add"),
            testId: "claim-linked-pages-add",
            onClick: () => useWebPages.getState().openDialog({ addresses: missing, folderId }),
          }}
        >
          {t(missing.length === 1 ? "claim.linkedPage" : "claim.linkedPages", {
            pages: new Intl.ListFormat(language, { type: "conjunction" }).format(
              missing.map(shownPage),
            ),
          })}
        </ProblemLine>
      )}
    </>
  );
}
