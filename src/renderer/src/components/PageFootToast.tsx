import { type ReactNode, useRef } from "react";
import { useMessageClearance } from "../pageFoot";

/** Floats a centered toast above any visible `[data-page-foot]` inside its tab (#4853) and the undo pill. */
export function PageFootToast({ shown, children }: { shown: boolean; children?: ReactNode }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const bottom = useMessageClearance(wrapper, shown, 12);
  return (
    <div
      ref={wrapper}
      style={bottom > 0 ? { bottom } : undefined}
      className="pointer-events-none absolute inset-x-6 bottom-6 z-[32] flex justify-center"
    >
      {children}
    </div>
  );
}
