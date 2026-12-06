import { type KeyboardEvent, useState } from "react";
import { useT } from "../i18n";

/** Shows the current page; typing a number and pressing Enter goes there. */
export function PageNumberInput({
  current,
  count,
  onGo,
}: {
  current: number;
  count: number;
  onGo(page: number): void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const go = () => {
    const page = Number.parseInt(draft ?? "", 10);
    if (Number.isFinite(page)) onGo(Math.min(Math.max(page, 1), count));
    setDraft(null);
  };
  return (
    <input
      data-testid="pdf-page-number"
      aria-label={t("viewer.page.number")}
      inputMode="numeric"
      value={draft ?? String(current)}
      onChange={(event) => setDraft(event.target.value.replace(/\D/g, ""))}
      onFocus={(event) => event.target.select()}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") go();
        if (event.key === "Escape" && draft !== null) {
          event.preventDefault(); // keep the panel open
          setDraft(null);
        }
      }}
      onBlur={() => setDraft(null)}
      className="viewer-page-input"
      // Wide enough for the largest page number.
      style={{ width: `max(32px, calc(${String(count).length}ch + 12px))` }}
    />
  );
}
