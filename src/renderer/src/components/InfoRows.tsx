import type { ReactNode, Ref } from "react";

/** Get info's rows: a label and what it says, two columns. */
export function Rows({ children }: { children: ReactNode }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 px-4 py-3 text-ui leading-5 select-text">
      {children}
    </dl>
  );
}

export function Row({
  label,
  testId,
  focusRef,
  children,
}: {
  label: string;
  testId: string;
  focusRef?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-ink-meta">{label}</dt>
      <dd
        ref={focusRef}
        tabIndex={focusRef ? -1 : undefined}
        data-testid={testId}
        className="min-w-0 break-words text-ink [overflow-wrap:anywhere]"
      >
        {children}
      </dd>
    </>
  );
}
