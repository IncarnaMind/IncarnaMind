/**
 * Something awaiting the User's check, such as a reference record's field: a
 * hollow ring in `review`, 9px with a 1.5px stroke, in a dot's 10px place.
 */
export function ReviewRing() {
  return (
    <span
      aria-hidden="true"
      data-testid="review-ring"
      className="flex size-2.5 shrink-0 items-center justify-center"
    >
      <span className="size-[9px] rounded-full border-[1.5px] border-review" />
    </span>
  );
}
