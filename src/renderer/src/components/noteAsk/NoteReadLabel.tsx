import type { NoteReadBatch } from "../../../../core/api";
import { type NoteReadKind, noteReadSegments } from "../../../../shared/noteRead";
import { useT } from "../../i18n";

/** Renders a bounded read label so Document and Folder names shorten with an ellipsis while counts stay visible. */
export function ReadLabel({
  batch,
  kind,
  className,
  testId,
}: {
  batch: NoteReadBatch;
  kind: NoteReadKind;
  className?: string;
  testId?: string;
}) {
  const t = useT();
  const segments = noteReadSegments(batch, kind, t);
  return (
    <span
      data-testid={testId}
      className={className ? `${className} note-read-parts` : "note-read-parts"}
    >
      {segments.map((segment, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: static segments of one label
          key={index}
          className={segment.clip ? "note-read-name" : "note-read-fixed"}
        >
          {segment.text}
        </span>
      ))}
    </span>
  );
}
