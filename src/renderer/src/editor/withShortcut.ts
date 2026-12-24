import type { Translate } from "../objects";

/** A button's name with its shortcut, "Close tab (⌘W)"; "关闭标签页（⌘W）". */
export const withKeys = (t: Translate, label: string, keys: string | null | undefined): string =>
  keys ? t("line.actionKeys", { label, keys }) : label;
