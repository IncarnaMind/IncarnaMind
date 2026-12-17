import { useId } from "react";
import type { UpdateOffer } from "../../../shared/bridge";
import { files } from "../core";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { CloseLineIcon } from "./icons";

/**
 * A new version, at the foot of the sidebar (#1042): Restart installs one that has downloaded, and
 * Download opens the page of one this copy can't install itself. ✕ hides it for that version.
 */
export function UpdateCard({ offer }: { offer: UpdateOffer }) {
  const t = useT();
  const id = useId();
  const ready = offer.kind === "ready";
  const line = t(ready ? "update.card.ready" : "update.card.out", { version: offer.version });
  const hide = () =>
    void useAppStore.getState().updateSettings({ device: { updateDismissed: offer.version } });
  return (
    <section
      aria-labelledby={`${id}-line`}
      data-testid="update-card"
      data-kind={offer.kind}
      className="relative mx-2 mb-2 shrink-0 rounded-lg bg-sheet p-2.5 shadow-[inset_0_0_0_1px_var(--color-rule)]"
    >
      <p className="break-words break-keep text-ui leading-5 text-ink">
        {/* Room for ✕ on the first row only: the rows below take the card's full width, so at the
            narrowest sidebar "· Download" still fits beside the line's last word. */}
        <span aria-hidden="true" className="float-right ml-2 h-5 w-[22px]" />
        <span id={`${id}-line`}>{line}</span>
        <span className="whitespace-nowrap">
          <span aria-hidden="true">{"\u00A0·\u00A0"}</span>
          <button
            type="button"
            data-testid="update-action"
            onClick={() => (ready ? files.restartToUpdate(offer.version) : files.openUpdatePage())}
            className="rounded-sm text-ui leading-5 text-accent underline-offset-2 hover:underline focus-visible:outline-offset-0"
          >
            {t(ready ? "update.card.restart" : "update.card.download")}
          </button>
        </span>
      </p>
      <button
        type="button"
        data-testid="update-hide"
        aria-label={t("update.card.hide")}
        title={t("update.card.hide")}
        onClick={hide}
        className="absolute top-[9px] right-2.5 inline-flex size-[22px] items-center justify-center rounded-md text-ink-meta hover:bg-chip hover:text-ink focus-visible:outline-offset-0"
      >
        <CloseLineIcon />
      </button>
    </section>
  );
}
