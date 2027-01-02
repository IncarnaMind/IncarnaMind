import { useRef } from "react";
import { menuKeysLabel } from "../commands/keymap";
import { commands } from "../commands/registry";
import { withKeys } from "../editor/withShortcut";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { FilePlusIcon, FolderLineIcon, MindLineIcon } from "./icons";
import { NewMenu } from "./NewMenu";
import { buttonStyle } from "./ui";

/**
 * The three ways to start — Add Documents…, Link a folder… and New note (with its ▾ menu) —
 * shared between Home and the empty page when no tab is open.
 */
export function StartActions({
  place,
  primary = "none",
  centered = false,
  className = "",
}: {
  place: "home" | "empty";
  primary?: "add" | "new" | "none";
  centered?: boolean;
  className?: string;
}) {
  const t = useT();
  const pickDocuments = useAppStore((state) => state.pickDocuments);
  const addLinkedFolder = useAppStore((state) => state.addLinkedFolder);
  const creating = useRef(false);
  const newMind = commands.get("mind.new");
  const newMindKeys = newMind ? menuKeysLabel(newMind) : null;
  const iconClass = place === "home" ? "@max-[540px]/home:hidden" : undefined;
  const prefix = place === "home" ? "home" : "empty-page";
  const newVariant = primary === "new" ? "primary" : "secondary";

  // A double-click's second press comes while the first Note is still being made: it makes
  // none (#2771).
  const runNewMind = async () => {
    if (creating.current) return;
    creating.current = true;
    try {
      await commands.run("mind.new");
    } catch (error: unknown) {
      useAppStore.getState().reportError(error);
    } finally {
      creating.current = false;
    }
  };

  return (
    <div
      className={`flex max-w-full flex-wrap gap-2 ${centered ? "justify-center" : ""} ${className}`}
    >
      <button
        type="button"
        data-testid={`${prefix}-add-files`}
        onClick={() => void pickDocuments()}
        className={buttonStyle(primary === "add" ? "primary" : "secondary")}
      >
        <FilePlusIcon aria-hidden="true" className={iconClass} />
        {t("startGuide.documents.addFiles")}
      </button>
      <button
        type="button"
        data-testid={`${prefix}-link-folder`}
        onClick={() => void addLinkedFolder()}
        className={buttonStyle("secondary")}
      >
        <FolderLineIcon aria-hidden="true" className={iconClass} />
        {t("startGuide.documents.linkFolder")}
      </button>
      <span className="flex">
        <button
          type="button"
          data-testid={`${prefix}-new-mind`}
          title={withKeys(t, t("menu.newMind"), newMindKeys)}
          onClick={() => void runNewMind()}
          className={`${buttonStyle(newVariant)} rounded-r-none`}
        >
          <MindLineIcon aria-hidden="true" className={iconClass} />
          {t("menu.newMind")}
        </button>
        <NewMenu place={place} variant={newVariant} />
      </span>
    </div>
  );
}
