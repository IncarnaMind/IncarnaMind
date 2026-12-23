import type { WordExportPreferences } from "../../../core/api";
import { commentsHint, fileCommentsHint } from "../exportChecks";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { MarkAiTextRow } from "./MarkAiText";
import { SwitchRow } from "./SwitchRow";

/** The hint of the tracked-changes switch, with the name a link to where it is changed. */
function TrackedAsHint({ name }: { name: string }) {
  const t = useT();
  const openSettings = useAppStore((state) => state.openSettings);
  // The name sits in the sentence wherever the language puts it, so the sentence is cut at it.
  const mark = "\u0000";
  const [before = "", after = ""] = t("export.trackChanges.hint", { name: mark }).split(mark);
  return (
    <>
      {before}
      <button
        type="button"
        data-testid="export-author-name"
        onClick={() => openSettings("general", "author-name")}
        className="underline"
      >
        {name}
      </button>
      {after}
    </>
  );
}

/**
 * A Word file's review choices (#107): the User's edits as tracked changes,
 * for a Mind imported from a Word file, and IncarnaMind's comments on AI
 * text and on Citations whose check failed.
 */
export function WordReviewRows({
  draft,
  fromWord,
  othersFile,
  myComments,
  fileComments,
  includeMine,
  onChange,
  onOthersChange,
  onIncludeMine,
}: {
  draft: WordExportPreferences;
  fromWord: boolean;
  /** A Note made by Verify from someone else's file: this Note's own comment switch (#110); null for the User's own. */
  othersFile: { checked: boolean } | null;
  /** The User's own comments, which go into the file only if asked (#328). */
  myComments: number;
  /** Comments and replies already in the original Word file, which Word exports keep (#3821). */
  fileComments: number;
  /** This Note's own choice, if it was made here: another Note's choice doesn't show. */
  includeMine: boolean;
  onChange(next: WordExportPreferences): void;
  onOthersChange(checked: boolean): void;
  onIncludeMine(checked: boolean): void;
}) {
  const t = useT();
  const author = useAppStore((state) => state.settings?.author ?? "");
  const fileCommentsNote = fileCommentsHint(fileComments, t);
  return (
    <>
      {fromWord && (
        <SwitchRow
          label={t("export.trackChanges")}
          hint={<TrackedAsHint name={author} />}
          checked={draft.trackChanges}
          onChange={(trackChanges) => onChange({ ...draft, trackChanges })}
          testId="export-track-changes"
        />
      )}
      <MarkAiTextRow
        value={draft.markAiText}
        onChange={(markAiText) => onChange({ ...draft, markAiText })}
      />
      {othersFile ? (
        <SwitchRow
          label={t("export.commentFailedChecks")}
          hint={t(commentsHint(othersFile.checked))}
          checked={othersFile.checked}
          onChange={onOthersChange}
          testId="export-comment-failed-checks"
        />
      ) : (
        <SwitchRow
          label={t("export.commentFailedChecks")}
          hint={t(commentsHint(null))}
          checked={draft.commentFailedChecks}
          onChange={(commentFailedChecks) => onChange({ ...draft, commentFailedChecks })}
          testId="export-comment-failed-checks"
        />
      )}
      {myComments > 0 ? (
        <SwitchRow
          label={t("export.includeMyComments")}
          hint={
            fileCommentsNote ? (
              <span data-testid="export-file-comments">{fileCommentsNote}</span>
            ) : undefined
          }
          checked={includeMine}
          onChange={onIncludeMine}
          testId="export-include-my-comments"
        />
      ) : (
        fileCommentsNote && (
          <p data-testid="export-file-comments" className="py-2.5 text-ui leading-5 text-ink-meta">
            {fileCommentsNote}
          </p>
        )
      )}
    </>
  );
}
