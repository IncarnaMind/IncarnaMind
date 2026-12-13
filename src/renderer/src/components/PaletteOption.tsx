import type { ReactNode } from "react";
import { commandIcon } from "../commands/commandIcons";
import { commands } from "../commands/registry";
import type { PaletteItem } from "../palette";
import {
  CheckLineIcon,
  ConversationLineIcon,
  DocumentLineIcon,
  MindLineIcon,
  NoteLineIcon,
  SparkLineIcon,
} from "./icons";
import { Marked } from "./Marked";

export function Key({ children }: { children: ReactNode }) {
  return (
    <kbd className="shrink-0 rounded-sm border border-rule px-1 font-sans text-small leading-4 text-ink-meta">
      {children}
    </kbd>
  );
}

function ItemIcon({ item }: { item: PaletteItem }) {
  const className = "size-4 shrink-0 text-ink-meta";
  switch (item.kind) {
    case "object":
      return <>{item.icon(className)}</>;
    case "note":
      return <MindLineIcon className={className} />;
    case "passage":
      return item.mindId === null ? (
        <DocumentLineIcon kind={item.documentKind} className={className} />
      ) : (
        <MindLineIcon className={className} />
      );
    case "annotation":
      return <NoteLineIcon className={className} />;
    case "said":
      return <ConversationLineIcon className={className} />;
    case "ask":
      return <SparkLineIcon className={className} />;
    case "command": {
      const command = commands.get(item.id);
      const Icon = command && commandIcon(command);
      return Icon ? (
        <Icon className={className} />
      ) : (
        <span aria-hidden="true" className="size-4 shrink-0" />
      );
    }
  }
}

export function PaletteOption({
  id,
  item,
  active,
  stale = false,
  onPoint,
  onChoose,
}: {
  id: string;
  item: PaletteItem;
  active: boolean;
  stale?: boolean;
  onPoint(): void;
  onChoose(inTab: boolean): void;
}) {
  const words =
    item.kind === "note" ||
    item.kind === "passage" ||
    item.kind === "annotation" ||
    item.kind === "said";
  const ranges = item.kind === "object" || item.kind === "command" ? item.ranges : [];
  const purpose = item.kind === "command" ? item.purpose : "";
  const twoLines = words || purpose !== "";
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the field owns the keys (aria-activedescendant).
    <div
      id={id}
      role="option"
      tabIndex={-1}
      aria-selected={active}
      data-testid="palette-item"
      data-kind={item.kind === "object" ? item.ref.kind : item.kind}
      data-key={item.key}
      data-stale={stale || undefined}
      // Choosing with the pointer keeps the focus in the field until it closes.
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={onPoint}
      onClick={(event) => onChoose(event.metaKey || event.ctrlKey)}
      className={`flex cursor-default gap-2.5 rounded-md px-2 ${
        twoLines ? "items-start py-1.5" : "h-9 items-center"
      } ${active ? "bg-hover" : ""} ${stale ? "opacity-50" : ""}`}
    >
      <span className={`flex shrink-0 ${twoLines ? "pt-0.5" : ""}`}>
        <ItemIcon item={item} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-ui text-ink" title={item.name}>
            <Marked text={item.name} ranges={ranges} />
          </span>
          {item.meta && (
            <span className="min-w-0 shrink truncate text-small text-ink-meta" title={item.meta}>
              {item.meta}
            </span>
          )}
        </span>
        {words && (
          <span className="block truncate text-ui leading-5 text-ink-secondary">
            <Marked text={item.excerpt} ranges={item.highlights} />
          </span>
        )}
        {purpose !== "" && (
          <span
            data-testid="palette-purpose"
            className="block truncate text-small leading-4 text-ink-meta"
            title={purpose}
          >
            {purpose}
          </span>
        )}
      </span>
      {item.kind === "command" && item.checked && (
        <CheckLineIcon data-testid="palette-checked" className="shrink-0 text-ink-meta" />
      )}
      {item.kind === "command" && item.shortcut && (
        <span className="shrink-0 text-small text-ink-meta">{item.shortcut}</span>
      )}
      {active && item.kind !== "command" && (
        <span className={`flex shrink-0 ${words ? "pt-0.5" : ""}`}>
          <Key>↵</Key>
        </span>
      )}
    </div>
  );
}
