import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { UnaskedCheck } from "../answers/checks/verify";
import type { MakeFileCheckResult } from "../answers/checks/verifyUnits";
import type { Document } from "../api";
import type { Language } from "../language";
import type { StoredHandedVersion } from "./index";

interface UnreadWordsDeps {
  say(key: MessageKey, params?: MessageParams): string;
  language?: () => Language;
}

export function unreadWords(
  deps: Pick<UnreadWordsDeps, "say">,
  result: Exclude<MakeFileCheckResult, { ok: true }>,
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
  result: Exclude<MakeFileCheckResult, { ok: true }>,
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

export function notCheckedWords(
  deps: Pick<UnreadWordsDeps, "say">,
  outcome: UnaskedCheck,
): string | null {
  switch (outcome.kind) {
    case "checked":
    case "nothing":
      return null;
    case "not-asked":
      return deps.say(
        `agents.handOver.notChecked.${
          outcome.reason === "consent-needed" || outcome.reason === "local-mode"
            ? outcome.reason
            : outcome.reason === "no-documents"
              ? "no-documents"
              : "not-ready"
        }`,
      );
    case "no-documents":
      return deps.say("agents.handOver.notChecked.no-documents");
    case "local-mode":
      return deps.say("agents.handOver.notChecked.local-mode");
    case "failed":
      return deps.say("agents.handOver.notChecked.failed", { message: outcome.error.message });
    case "cancelled":
      return deps.say("agents.check.stopped.user");
    default:
      return deps.say("agents.handOver.notChecked.not-ready");
  }
}

export function cardNotCheckedWords(
  deps: Pick<UnreadWordsDeps, "say">,
  outcome: UnaskedCheck,
): string | null {
  switch (outcome.kind) {
    case "checked":
    case "nothing":
      return null;
    case "not-asked":
      return outcome.reason === "consent-needed" ||
        outcome.reason === "local-mode" ||
        outcome.reason === "no-documents"
        ? deps.say(`noteColumn.saved.notChecked.${outcome.reason}`)
        : null;
    case "no-documents":
      return deps.say("noteColumn.saved.notChecked.no-documents");
    case "local-mode":
      return deps.say("noteColumn.saved.notChecked.local-mode");
    case "failed":
      return deps.say("noteColumn.saved.notChecked.failed", { message: outcome.error.message });
    case "cancelled":
      return deps.say("noteColumn.saved.notChecked.cancelled");
    default:
      return null;
  }
}

const READABLE_STATUSES = new Set<Document["status"]>(["ready", "embedding", "waiting-for-model"]);

/**
 * Tracks handed versions refused due to a transient mixed-version read vs a permanent unread
 * failure so a mixed-version refusal picks up again once those same bytes are current (#4392).
 */
export function createUnreadTracker(deps: {
  say(key: MessageKey, params?: MessageParams): string;
  document(documentId: string): Document;
  existingCheck?(documentId: string, contentHash: string): string | null;
}) {
  const versionChanged = new Set<string>();
  const terminal = new Set<string>();

  return {
    record(versionId: string, made: Exclude<MakeFileCheckResult, { ok: true }>): void {
      if (made.reason === "unreadable" && made.versionChanged) {
        versionChanged.add(versionId);
        terminal.delete(versionId);
      } else {
        terminal.add(versionId);
        versionChanged.delete(versionId);
      }
    },

    markChanged(versionId: string): void {
      versionChanged.add(versionId);
      terminal.delete(versionId);
    },

    isChanged(versionId: string): boolean {
      return versionChanged.has(versionId);
    },

    clear(versionId: string): void {
      versionChanged.delete(versionId);
      terminal.delete(versionId);
    },

    canResume(
      documentId: string | null,
      version: StoredHandedVersion,
      contentHash: string,
    ): boolean {
      if (documentId === null) return false;
      const doc = deps.document(documentId);
      if (doc.contentHash !== contentHash) return false;
      if (deps.existingCheck?.(documentId, contentHash) != null) return true;
      if (versionChanged.has(version.id)) return true;
      if (terminal.has(version.id)) return false;
      return (
        version.unread === deps.say("agents.handOver.unread.unreadable") &&
        READABLE_STATUSES.has(doc.status)
      );
    },
  };
}
