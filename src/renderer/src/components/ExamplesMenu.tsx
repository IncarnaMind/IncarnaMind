import type { ExampleGroup } from "../../../core/api";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { MindLineIcon, TrashLineIcon } from "./icons";
import { MenuItemParts } from "./MenuItemParts";
import { dangerItemClass, menuItemClass, menuRuleClass } from "./ui";

export function ExampleChoices({
  more,
  close,
}: {
  more: readonly ExampleGroup[];
  close: () => void;
}) {
  const t = useT();
  const openExample = useAppStore((state) => state.openExample);
  const removeExamples = useAppStore((state) => state.removeExamples);
  const choose = (action: () => Promise<void>) => () => {
    close();
    void action();
  };
  return (
    <>
      {more.map((group) => (
        <button
          key={group}
          type="button"
          role="menuitem"
          data-testid="example-more-link"
          data-group={group}
          onClick={choose(() => openExample(group))}
          className={`${menuItemClass} pl-2`}
        >
          <MenuItemParts icon={MindLineIcon} label={t(`examples.group.${group}`)} />
        </button>
      ))}
      {more.length > 0 && <div className={menuRuleClass} />}
      <button
        type="button"
        role="menuitem"
        data-testid="examples-remove"
        onClick={choose(removeExamples)}
        className={`${menuItemClass} pl-2 ${dangerItemClass}`}
      >
        <MenuItemParts icon={TrashLineIcon} label={t("examples.banner.remove")} />
      </button>
    </>
  );
}
