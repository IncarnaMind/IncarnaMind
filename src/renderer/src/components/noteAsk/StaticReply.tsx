import { useEffect, useRef } from "react";

/**
 * Invisible height-holding placeholder for an older reply before its TipTap editor mounts
 * on scroll proximity or idle time.
 */
export function StaticReply({
  text,
  turnId,
  onPromote,
  observeTurn,
}: {
  text: string;
  turnId?: string;
  onPromote?: () => void;
  observeTurn?: (turnId: string, element: HTMLElement) => () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    return node && turnId && observeTurn ? observeTurn(turnId, node) : undefined;
  }, [turnId, observeTurn]);
  return (
    <div
      ref={ref}
      className="note-ask-reply-frame"
      onPointerEnter={onPromote}
      onFocusCapture={onPromote}
    >
      <div
        data-static-reply="true"
        aria-hidden="true"
        className="mind-editor assistant-answer-text note-ask-reply-text"
        style={{ visibility: "hidden", whiteSpace: "pre-wrap" }}
      >
        {text}
      </div>
    </div>
  );
}
