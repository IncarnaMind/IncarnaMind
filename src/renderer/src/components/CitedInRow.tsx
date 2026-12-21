import { useState } from "react";
import { mindName } from "../../../shared/naming";
import { openAtCitation, useNotesCiting } from "../citedIn";
import { useLanguage, useT } from "../i18n";
import { formatCount } from "../linkedFolders";
import { Row } from "./InfoRows";

const linkClass = "rounded-sm text-left text-accent underline-offset-2 hover:underline";

/** Which Notes cite the Document (#345): their count, and the list of them in place. */
export function CitedInRow({ documentId }: { documentId: string }) {
  const t = useT();
  const language = useLanguage();
  const notes = useNotesCiting(documentId);
  const [shown, setShown] = useState(false);
  if (notes.length === 0) return null;
  return (
    <Row label={t("info.citedIn")} testId="info-cited-in">
      <button
        type="button"
        data-testid="info-cited-in-count"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
        className={linkClass}
      >
        {notes.length === 1
          ? t("info.citedIn.notes.one")
          : t("info.citedIn.notes.other", { count: formatCount(notes.length, language) })}
      </button>
      {shown && (
        <ul data-testid="info-cited-in-notes" className="mt-1 space-y-0.5">
          {notes.map((note) => {
            const name = mindName(note.mind) || t("mind.untitled");
            return (
              <li key={note.mind.id}>
                <button
                  type="button"
                  title={name}
                  onClick={() => void openAtCitation(note, documentId)}
                  className={`block max-w-full truncate ${linkClass}`}
                >
                  {name}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Row>
  );
}
