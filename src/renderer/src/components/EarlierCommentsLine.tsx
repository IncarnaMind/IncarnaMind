import { useT } from "../i18n";
import { ProblemLine } from "./ProblemLine";

/** How many comments an earlier check left in a Word file, with Show, which leaves them hidden again. */
export function EarlierCommentsLine({
  count,
  open,
  toggle,
  className,
}: {
  count: number;
  open: boolean;
  toggle(): void;
  className: string;
}) {
  const t = useT();
  if (count === 0) return null;
  return (
    <ProblemLine
      role="status"
      testId="earlier-comments"
      className={className}
      action={{
        label: t(open ? "comments.earlier.hide" : "comments.earlier.show"),
        testId: "earlier-comments-toggle",
        onClick: toggle,
      }}
    >
      {count === 1 ? t("comments.earlier.one") : t("comments.earlier", { count })}
    </ProblemLine>
  );
}
