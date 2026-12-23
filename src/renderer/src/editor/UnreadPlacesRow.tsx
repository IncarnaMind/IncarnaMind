import type { UnreadPlace } from "../../../shared/unreadPlaces";
import { unreadPictureParts, unreadPlacesParts } from "../../../shared/unreadWords";
import type { UnreadPicture } from "../../../shared/verification";
import { ClaimMarkIcon } from "../components/icons";
import { useLanguage, useT } from "../i18n";

/** Where a press goes: a page where one is known, otherwise the place in the text or its words. */
type UnreadSpot = Pick<UnreadPlace, "at" | "words" | "page">;

/** What the row names first that can be shown: a place before a picture. */
const firstOf = (
  places: readonly UnreadPlace[],
  [picture]: readonly UnreadPicture[],
): UnreadSpot | undefined =>
  places.find(({ nowhere }) => !nowhere) ??
  (picture && {
    at: 0,
    words: picture.words,
    ...(picture.page !== null && { page: picture.page }),
  });

/** What no check reads, by kind and number (#4978, #4992), on a check card's row; a press goes to the first. */
export function UnreadPlacesRow({
  places,
  pictures = [],
  testId,
  onShow,
}: {
  places: readonly UnreadPlace[];
  pictures?: readonly UnreadPicture[] | undefined;
  testId: string;
  onShow: (first: UnreadSpot) => void;
}) {
  const t = useT();
  const language = useLanguage();
  if (places.length + pictures.length === 0) return null;
  const words = [
    ...unreadPlacesParts({ unreadPlaces: places }, t, language),
    ...unreadPictureParts(pictures.length, t, language),
  ].join(" · ");
  const row = { "data-testid": testId, "data-count": places.length + pictures.length };
  const said = (
    <>
      <span className="check-row-mark">
        <ClaimMarkIcon state="not-checked" className="mind-health-icon" />
      </span>
      <span className="check-row-text">{words}</span>
    </>
  );
  const first = firstOf(places, pictures);
  if (!first) {
    return (
      <div {...row} className="check-row">
        {said}
      </div>
    );
  }
  return (
    <button
      type="button"
      {...row}
      className="check-row"
      aria-label={t("unreadPlaces.show", { places: words })}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onShow(first)}
    >
      {said}
    </button>
  );
}
