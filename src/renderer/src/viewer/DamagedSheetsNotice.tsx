import { unreadPartsText } from "../../../shared/unreadFiles";
import { useT } from "../i18n";

/** The sheets of a workbook whose part is missing or broken, said above its tabs as the unread lists say them (#3963). */
export function DamagedSheetsNotice({ names }: { names: readonly string[] }) {
  const t = useT();
  if (names.length === 0) return null;
  const parts = { hiddenSheets: [], rowsCut: [], sheetsNotRead: [], damagedSheets: [...names] };
  return (
    <p data-testid="viewer-sheet-damaged" className="viewer-sheet-notice">
      {unreadPartsText(parts, t)}
    </p>
  );
}
