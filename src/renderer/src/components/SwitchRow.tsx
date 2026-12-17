import { type ReactNode, useId } from "react";
import { Switch } from "./Switch";
import { hintClass } from "./ui";

/** A switch in a row of a sheet, with what it does under its label. */
export function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  testId,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange(checked: boolean): void;
  testId: string;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <div className="flex min-w-0 flex-col">
        <label htmlFor={id} className="text-ui text-ink">
          {label}
        </label>
        {hint && (
          <span id={`${id}-hint`} className={hintClass}>
            {hint}
          </span>
        )}
      </div>
      <Switch
        id={id}
        testId={testId}
        checked={checked}
        describedBy={hint ? `${id}-hint` : undefined}
        onChange={onChange}
        className="shrink-0"
      />
    </div>
  );
}
