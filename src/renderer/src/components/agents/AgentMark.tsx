import type { AgentClientId } from "../../../../core/api";
import { ComputerLineIcon, PlusLineIcon } from "../icons";
import { LogoDrawing, ProviderLogo } from "../providers/ProviderLogo";
import { PROVIDER_LOGOS } from "../providers/providerLogos";

/** An app drawn with its maker's mark, where the app has none of its own. */
const MAKER: Partial<Record<AgentClientId, string>> = {
  "claude-desktop": "anthropic",
  "claude-code": "anthropic",
  codex: "openai",
  "gemini-cli": "google",
  antigravity: "google",
  "qwen-code": "qwen",
  "kimi-code": "kimi",
  "minimax-code": "minimax",
};

/** The mark an app is drawn with in providerLogos.ts, by its maker or its own; null for none. */
export const markOf = (id: string | null): string | null =>
  id === null
    ? null
    : ((MAKER as Readonly<Record<string, string | undefined>>)[id] ??
      (PROVIDER_LOGOS[id] ? id : null));

/** An app's 32px tile: its mark, else the first letter of its name; Other agent a plus. */
export function AgentMark({ id, name }: { id: AgentClientId | null; name: string }) {
  const fallback =
    id === "other" ? (
      <PlusLineIcon />
    ) : (
      <span className="text-ui leading-none">{[...name][0]?.toLocaleUpperCase() ?? ""}</span>
    );
  return <ProviderLogo id={markOf(id)} fallback={fallback} />;
}

/** Small inline mark for Note-box chips (#4442): the program's logo, else the computer icon. */
export function AgentInlineMark({
  id,
  className = "note-ask-agent-mark",
}: {
  id: string | null;
  className?: string;
}) {
  const mark = markOf(id);
  const paths = mark ? PROVIDER_LOGOS[mark] : undefined;
  if (paths) return <LogoDrawing paths={paths} className={className} />;
  return <ComputerLineIcon className={className} aria-hidden="true" />;
}

/** An app's state in two or three words, such as being on this computer. */
export function AgentChip({ children }: { children: string }) {
  return (
    <span className="inline-block shrink-0 rounded-sm bg-chip px-1.5 text-small leading-[18px] whitespace-nowrap text-ink-meta">
      {children}
    </span>
  );
}
