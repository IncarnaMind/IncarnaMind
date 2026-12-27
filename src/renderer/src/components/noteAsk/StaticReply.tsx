const CITATION_HANDLE_RE = /\s*\[:[^\]]+\]/g;

/** Lightweight static rendering of an older reply's prose before its TipTap editor mounts in idle time. */
export function StaticReply({ text, onPromote }: { text: string; onPromote?: () => void }) {
  const paragraphs = text
    .replace(CITATION_HANDLE_RE, "")
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  return (
    <div className="note-ask-reply-frame" onPointerEnter={onPromote} onFocusCapture={onPromote}>
      <div
        data-testid="note-ask-reply"
        className="mind-editor assistant-answer-text note-ask-reply-text"
      >
        {(paragraphs.length > 0 ? paragraphs : [""]).map((part, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static preview paragraphs never reorder
          <p key={index}>{part}</p>
        ))}
      </div>
    </div>
  );
}
