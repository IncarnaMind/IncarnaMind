import { useState } from "react";
import type { Document } from "../../../core/api";
import { ProblemLine } from "../components/ProblemLine";
import { useT } from "../i18n";
import { saveSpeakers, useNotesUnnamed } from "../speakersInNotes";
import { useAppStore } from "../store";

/** Where a Speaker was named: the notes written from this Transcript couldn't take the name (#5036). */
export function NotesUnnamedLine({ document }: { document: Document }) {
  const t = useT();
  const unnamed = useNotesUnnamed((state) => state[document.id] === true);
  const [trying, setTrying] = useState(false);
  if (!unnamed) return null;
  const again = () => {
    setTrying(true);
    void saveSpeakers({
      documentId: document.id,
      speakers: document.speakers ?? { labels: {}, lines: {} },
    })
      .catch(useAppStore.getState().reportError)
      .finally(() => setTrying(false));
  };
  return (
    <ProblemLine
      testId="transcript-notes-unnamed"
      className="shrink-0 border-b border-rule bg-sheet px-4 py-1.5"
      action={{ label: t("meetings.fill.tryAgain"), onClick: again, disabled: trying }}
    >
      {t("transcript.speaker.notInNotes")}
    </ProblemLine>
  );
}
