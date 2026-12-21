import type { Ref } from "react";

export function Switch({
  checked,
  onChange,
  testId,
  id,
  ariaLabel,
  describedBy,
  disabled,
  busy,
  className,
  ref,
}: {
  checked: boolean;
  onChange(checked: boolean): void;
  testId?: string;
  id?: string;
  ariaLabel?: string;
  describedBy?: string;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <input
      ref={ref}
      id={id}
      type="checkbox"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      aria-busy={busy}
      data-testid={testId}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      className={className ? `switch ${className}` : "switch"}
    />
  );
}
