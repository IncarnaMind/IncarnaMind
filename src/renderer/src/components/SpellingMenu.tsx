import { useEffect, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { files } from "../core";
import { useT } from "../i18n";
import { type Misspelling, misspelledAt } from "../spelling";
import { MenuItemParts } from "./MenuItemParts";
import { menuClass, menuItemClass, menuRuleClass } from "./ui";
import { openMenuFromRightClick, usePopoverMenu } from "./usePopoverMenu";

/** A misspelled word's corrections, and Add to Dictionary, first in the menu opened on it (#5207). */
export function SpellingItems({
  spelling,
  close,
}: {
  spelling: Misspelling;
  close: (options?: { instant?: boolean }) => void;
}) {
  const t = useT();
  const item = (key: string, testId: string, label: string, run: () => void) => (
    <button
      key={key}
      type="button"
      role="menuitem"
      data-testid={testId}
      title={label}
      onClick={() => {
        close({ instant: true });
        run();
      }}
      className={`${menuItemClass} pl-2`}
    >
      <MenuItemParts label={<span className="line-clamp-1 break-all">{label}</span>} />
    </button>
  );
  return (
    <>
      {spelling.corrections.map((each) =>
        item(each, "spelling-correction", each, () => spelling.correct(each)),
      )}
      {spelling.corrections.length > 0 && <div className={menuRuleClass} />}
      {item("", "spelling-add", t("menu.addToDictionary"), () => {
        files.addToDictionary(spelling.word);
        spelling.focus();
      })}
    </>
  );
}

/**
 * The menu of a misspelled word in a text box that has no menu of its own. Drawn in the dialog or
 * card the box is in, which takes no press outside it while it is open.
 */
export function SpellingMenu() {
  const t = useT();
  const menu = usePopoverMenu({ focus: "first" });
  const [asked, setAsked] = useState<{ spelling: Misspelling; within: Element } | null>(null);
  const button = menu.buttonProps.ref;
  useEffect(() => {
    const open = (
      event: MouseEvent | KeyboardEvent,
      point: { x: number; y: number } | undefined,
      buttons: number,
    ) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const spelling = misspelledAt(event.target, point);
      if (!spelling) return;
      event.preventDefault();
      const within = event.target.closest("dialog, [popover]") ?? document.body;
      const box = event.target.getBoundingClientRect();
      flushSync(() => setAsked({ spelling, within }));
      if (button.current)
        openMenuFromRightClick(
          button.current,
          buttons,
          point ?? { x: box.left + 24, y: box.bottom, above: box.top },
        );
    };
    const onContextMenu = (event: MouseEvent) =>
      open(event, { x: event.clientX, y: event.clientY }, event.buttons);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
        open(event, undefined, 0);
    };
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [button]);
  if (!asked) return null;
  return createPortal(
    <>
      <button
        {...menu.buttonProps}
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
      />
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("menu.spelling", { word: asked.spelling.word })}
        data-testid="spelling-menu"
        className={menuClass}
      >
        {menu.open && <SpellingItems spelling={asked.spelling} close={menu.close} />}
      </div>
    </>,
    asked.within,
  );
}
