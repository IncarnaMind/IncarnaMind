import type { ComponentProps } from "react";
import { LineAction } from "../components/ProblemLine";
import { useReadHiddenSheets } from "../components/useReadHiddenSheets";
import { UnreadPlacesRow } from "../editor/UnreadPlacesRow";
import type { FileCheckView } from "../fileCheck";

/** What a file's check didn't read, with the way to read a workbook's hidden sheets too. */
export function FileUnreadPlaces({
  documentId,
  file,
  ...row
}: { documentId: string | null; file: FileCheckView } & Pick<
  ComponentProps<typeof UnreadPlacesRow>,
  "onShow"
>) {
  const places = file.evaluation.health.unreadPlaces ?? [];
  const pictures = file.verification?.unread?.pictures;
  const hiddenSheets = useReadHiddenSheets(
    places.some(({ kind }) => kind === "hiddenSheet") ? documentId : null,
  );
  return (
    <div className="check-rows">
      <UnreadPlacesRow {...row} places={places} pictures={pictures} testId="file-unread-places" />
      {hiddenSheets && (
        <p className="check-card-note pl-8">
          <LineAction action={{ ...hiddenSheets, testId: "file-check-read-hidden-sheets" }} />
        </p>
      )}
    </div>
  );
}
