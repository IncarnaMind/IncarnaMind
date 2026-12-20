import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { FileCheckMade } from "../api";
import type { Language } from "../language";

interface UnreadWordsDeps {
  say(key: MessageKey, params?: MessageParams): string;
  language?: () => Language;
}

export function unreadWords(
  deps: Pick<UnreadWordsDeps, "say">,
  result: Exclude<FileCheckMade, { ok: true }>,
): string {
  switch (result.reason) {
    case "too-many":
      return deps.say(
        result.kind === "items"
          ? "agents.handOver.unread.too-many-items"
          : "agents.handOver.unread.too-many",
        {
          typed: result.typed,
          most: result.most,
        },
      );
    case "password-protected":
    case "no-text":
    case "range":
      return deps.say(`agents.handOver.unread.${result.reason}`);
    default:
      return deps.say("agents.handOver.unread.unreadable");
  }
}

export function cardUnreadWords(
  deps: UnreadWordsDeps,
  result: Exclude<FileCheckMade, { ok: true }>,
): string {
  if (result.reason === "too-many") {
    const most = new Intl.NumberFormat(deps.language?.() ?? "en").format(result.most);
    return deps.say(
      result.kind === "items" ? "noteColumn.saved.tooManyItems" : "noteColumn.saved.tooMany",
      { most },
    );
  }
  return unreadWords(deps, result);
}
