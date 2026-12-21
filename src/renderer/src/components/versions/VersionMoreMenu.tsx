import { useLayoutEffect, useState } from "react";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { MoreLineIcon, MoveLeftIcon, RestoreLineIcon } from "../icons";
import { MenuItemParts } from "../MenuItemParts";
import { setNoteMoreFilled } from "../tabs/noteControls";
import { menuClass, menuItemClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import { putBackItemVersion, useVersionView, type ViewingVersion } from "./useVersions";
import { VersionsMenuItem } from "./VersionChip";

/**
 * The ⋯ menu shown in a Note's tab strip while an older version is open read-only:
 * offers only actions that belong to the version on screen (Versions, Put back, Back to current),
 * never live-Note actions like Check, Tie out, Style, Print, Export, Duplicate, or Delete.
 */
export function VersionMoreMenu({
  tabId,
  viewing,
  label,
}: {
  tabId: string;
  viewing: ViewingVersion;
  label: string;
}) {
  const t = useT();
  const menu = usePopoverMenu({ focus: "first", align: "end" });
  const [puttingBack, setPuttingBack] = useState(false);

  useLayoutEffect(() => {
    setNoteMoreFilled(tabId, true);
    return () => setNoteMoreFilled(tabId, false);
  }, [tabId]);

  const onBack = () => useVersionView.getState().close(tabId);
  const onPutBack = async () => {
    if (puttingBack) return;
    setPuttingBack(true);
    try {
      await putBackItemVersion(viewing.target, viewing.version, viewing.numbered, onBack);
    } catch (error) {
      useAppStore.getState().reportError(error);
    } finally {
      setPuttingBack(false);
    }
  };

  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        data-testid="page-menu"
        aria-label={label}
        title={label}
        className="tab-strip-button"
      >
        <MoreLineIcon className="size-4" />
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={label}
        data-testid="page-actions"
        title=""
        className={menuClass}
      >
        {menu.open && (
          <>
            <VersionsMenuItem tabId={tabId} testId="page-versions" close={menu.close} />
            {viewing.version.canPutBack && (
              <button
                type="button"
                role="menuitem"
                data-testid="page-version-put-back"
                disabled={puttingBack}
                onClick={() => {
                  menu.close();
                  void onPutBack();
                }}
                className={`${menuItemClass} pl-2`}
              >
                <MenuItemParts icon={RestoreLineIcon} label={t("versions.bar.putBack")} />
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              data-testid="page-version-back"
              onClick={() => {
                menu.close();
                onBack();
              }}
              className={`${menuItemClass} pl-2`}
            >
              <MenuItemParts icon={MoveLeftIcon} label={t("versions.bar.back")} />
            </button>
          </>
        )}
      </div>
    </>
  );
}
