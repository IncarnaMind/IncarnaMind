import type { UnreadPlace } from "../../../shared/unreadPlaces";
import { unreadPlaceWords } from "../../../shared/unreadWords";
import { ClaimMarkIcon } from "../components/icons";
import { useLanguage, useT } from "../i18n";

/** What no check reads, by kind and number (#4978), on a check card's row; a press goes to the first. */
export function UnreadPlacesRow({
  places,
  testId,
  onShow,
}: {
  places: readonly UnreadPlace[];
  testId: string;
  onShow: (first: UnreadPlace) => void;
}) {
  const t = useT();
  const language = useLanguage();
  const [first] = places;
  if (!first) return null;
  const words = t("unreadPlaces.notRead", { places: unreadPlaceWords(places, t, language) });
  return (
    <button
      type="button"
      data-testid={testId}
      data-count={places.length}
      className="check-row"
      aria-label={t("unreadPlaces.show", { places: words })}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onShow(first)}
    >
      <span className="check-row-mark">
        <ClaimMarkIcon state="not-checked" className="mind-health-icon" />
      </span>
      <span className="check-row-text">{words}</span>
    </button>
  );
}
