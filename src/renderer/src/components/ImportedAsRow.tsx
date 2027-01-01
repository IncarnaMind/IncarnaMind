import type { Mind } from "../../../core/api";
import { mindName } from "../../../shared/naming";
import { useT } from "../i18n";
import { useInfo } from "../info";
import { useAppStore } from "../store";
import { Row } from "./InfoRows";

export function ImportedAsRow({ mind }: { mind: Mind }) {
  const t = useT();
  return (
    <Row label={t("info.mind")} testId="info-imported-as">
      <span className="block">{t("info.importedAs")}</span>
      <button
        type="button"
        data-testid="info-open-mind"
        title={t("document.openMind")}
        onClick={() => {
          useInfo.getState().close();
          useAppStore.getState().openMind(mind.id);
        }}
        className="rounded-sm text-left text-accent underline-offset-2 hover:underline"
      >
        {mindName(mind) || t("mind.untitled")}
      </button>
    </Row>
  );
}
