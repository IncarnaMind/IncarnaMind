import { useEffect, useState } from "react";
import type { Document } from "../../../core/api";
import { useAnnotations, useDocumentAnnotations } from "../annotations";
import { ProblemLine } from "../components/ProblemLine";
import { useT } from "../i18n";

const SEEN_KEY = "incarnamind.lostHighlightsSeen";
const MOST_SEEN = 200;

function seenVersions(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((each) => typeof each === "string") : [];
  } catch {
    return [];
  }
}

function keepSeen(version: string): string[] {
  const seen = [...seenVersions().filter((each) => each !== version), version].slice(-MOST_SEEN);
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // Not remembered, then: the line shows again the next time the file opens.
  }
  return seen;
}

/** Says once for a version that some highlights' words aren't in it, with the way to the list that keeps them. */
export function LostHighlightsLine({
  document,
  viewerId,
}: {
  document: Document;
  viewerId: string;
}) {
  const t = useT();
  const lost = useDocumentAnnotations(document.id)?.filter((each) => each.missing).length ?? 0;
  const listOpen = useAnnotations((state) => state.panelOpen[viewerId] === true);
  const room = useAnnotations((state) => state.room[viewerId] !== false);
  const version = `${document.id}:${document.contentHash}`;
  const [seen, setSeen] = useState(seenVersions);
  const known = seen.includes(version);
  // The list names each of them: once it was open there is nothing left to say.
  useEffect(() => {
    if (lost > 0 && listOpen && !known) setSeen(keepSeen(version));
  }, [lost, listOpen, known, version]);
  if (lost === 0 || listOpen || document.fileStatus !== "available" || known) {
    return null;
  }
  return (
    <ProblemLine
      role="status"
      testId="viewer-lost-highlights"
      className="shrink-0 px-4 py-2"
      action={
        room
          ? {
              label: t("annotations.lost.show"),
              testId: "viewer-lost-highlights-show",
              onClick: () => useAnnotations.getState().togglePanel(true, viewerId),
            }
          : undefined
      }
      also={{
        label: t("error.dismiss"),
        testId: "viewer-lost-highlights-dismiss",
        onClick: () => setSeen(keepSeen(version)),
      }}
    >
      {lost === 1 ? t("annotations.lost.one") : t("annotations.lost", { count: lost })}
    </ProblemLine>
  );
}
