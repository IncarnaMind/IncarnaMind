import type { MessageKey, MessageParams } from "../../shared/i18n";
import {
  type OmittedChosenDocuments,
  omittedChosenNotices,
} from "../answers/checks/chosenScopeReach";
import { CONVERSATION_INDEX_REL } from "./conversationFilesFormat";
import { AgentRefusedError } from "./refusals";
import type { ReportCiteOutcome } from "./reportCiteOutcome";

/**
 * Documents a sentence cited that changed since read, the files their new versions are in, and
 * those that went while the report laid them out again.
 */
export interface ChangedCite {
  documents: readonly string[];
  files?: readonly string[];
  deleted?: readonly string[];
  unshared?: readonly string[];
}

/** How a report's lines say things: its words, a list of items, and Documents' names. */
export interface CiteSay {
  t(key: MessageKey, params?: MessageParams): string;
  units(items: readonly string[]): string;
  names(names: readonly string[]): string;
}

/** The line telling the AI how to read again the Documents a report's sentences cited (#4392). */
export function changedCitesKey(changed: readonly ChangedCite[]): MessageKey {
  const one = changed.length === 1;
  // Where Documents are files, the changed ones are laid out again and read from there.
  if (changed.some((each) => (each.files ?? []).length > 0)) {
    return one ? "agents.check.changedFiles.one" : "agents.check.changedFiles";
  }
  return one ? "agents.check.changedCites.one" : "agents.check.changedCites";
}

/** The lines for sentences whose cited Documents changed, or went, since they were read. */
export function changedCiteLines(
  changed: readonly ({ n: number } & ChangedCite)[],
  say: CiteSay,
): string[] {
  const left = changed.filter(
    (each) =>
      each.documents.length > 0 ||
      ((each.deleted ?? []).length === 0 && (each.unshared ?? []).length === 0),
  );
  const docs = [...new Set(left.flatMap((each) => each.documents))];
  const files = [...new Set(left.flatMap((each) => each.files ?? []))];
  const went = (of: "deleted" | "unshared", key: MessageKey, one: MessageKey): string[] => {
    const these = changed.filter((each) => (each[of] ?? []).length > 0);
    if (these.length === 0) return [];
    return [
      say.t(these.length === 1 ? one : key, {
        documents: say.names([...new Set(these.flatMap((each) => each[of] ?? []))]),
        sentences: say.units(these.map((each) => String(each.n))),
      }),
    ];
  };
  return [
    ...(left.length > 0
      ? [
          say.t(changedCitesKey(left), {
            files: say.units(files),
            sentences: say.units(left.map((each) => String(each.n))),
            documents:
              docs.length > 0
                ? say.names(docs)
                : say.t("agents.check.changedCites.fallbackDocument"),
          }),
        ]
      : []),
    ...went("deleted", "agents.check.citedDeleted", "agents.check.citedDeleted.one"),
    ...went("unshared", "agents.check.citedUnshared", "agents.check.citedUnshared.one"),
  ];
}

/**
 * A report's lines for sentences whose Citations changed, went, or aren't known, and for files
 * quoted by a path whose Document was deleted: the index lists what is there now (#4392).
 */
export function reportCiteLines(
  changed: readonly ({ n: number } & ChangedCite)[],
  unknown: readonly number[],
  say: CiteSay,
  removedFiles: readonly string[] = [],
): string[] {
  return [
    ...changedCiteLines(changed, say),
    ...(removedFiles.length > 0
      ? [
          say.t("agents.check.quotedRemoved", {
            files: say.units(removedFiles),
            index: CONVERSATION_INDEX_REL,
          }),
        ]
      : []),
    ...(unknown.length > 0
      ? [
          say.t(
            unknown.length === 1 ? "agents.check.unknownCites.one" : "agents.check.unknownCites",
            { sentences: say.units(unknown.map(String)) },
          ),
        ]
      : []),
  ];
}

/** A report's line for supported sentences whose `replaced` quote could not be confirmed or kept (#4376). */
export function replacedNotKeptLines(
  sentences: readonly number[],
  say: Pick<CiteSay, "t" | "units">,
): string[] {
  if (sentences.length === 0) return [];
  return [
    say.t(
      sentences.length === 1 ? "agents.check.replacedNotKept.one" : "agents.check.replacedNotKept",
      { sentences: say.units(sentences.map(String)) },
    ),
  ];
}

/**
 * One report's file quotes that met a newer version of their Document than the AI read. A Note's
 * conversation can read a Document only as a file, so each such Document is laid out again, once
 * for the report, and its sentences name the file to read again (#4392). A file is named only for
 * a Document the program may still read once the layout has ended.
 */
export function createMovedFiles(
  layOutAgain: ((documentIds: readonly string[]) => Promise<ReadonlyMap<string, string>>) | null,
  now: { live(documentId: string): boolean; reached(): ReadonlySet<string> },
) {
  const moved = new Map<string, string>();
  const bySentence = new Map<number, readonly string[]>();
  let files: ReadonlyMap<string, string> = new Map();
  const gone = new Map<string, "deleted" | "unshared">();
  const removed = new Set<string>();
  return {
    track<Q extends { file: string }>(
      resolve: (quote: Q) => ReportCiteOutcome,
    ): (quote: Q) => ReportCiteOutcome {
      return (quote) => {
        const outcome = resolve(quote);
        if (outcome.kind === "changed" && outcome.documentId !== null) {
          moved.set(outcome.documentId, outcome.document ?? "");
        }
        if (outcome.kind === "document-removed") removed.add(quote.file);
        return outcome;
      };
    },
    /** The paths quoted whose Document was deleted: the AI may quote what is there now instead. */
    removed: (): readonly string[] => [...removed],
    sentence(n: number, outcomes: readonly ReportCiteOutcome[]): void {
      const ids = outcomes.flatMap((outcome) =>
        outcome.kind === "changed" && outcome.documentId !== null && moved.has(outcome.documentId)
          ? [outcome.documentId]
          : [],
      );
      if (ids.length > 0) bySentence.set(n, ids);
    },
    async layOut(): Promise<void> {
      if (moved.size === 0 || !layOutAgain) return;
      files = await layOutAgain([...moved.keys()]);
      const reached = now.reached();
      for (const id of moved.keys()) {
        if (!now.live(id)) gone.set(id, "deleted");
        else if (!reached.has(id)) gone.set(id, "unshared");
      }
    },
    changed(n: number, documents: readonly string[]): ChangedCite {
      const ids = bySentence.get(n) ?? [];
      const namesOf = (state: "deleted" | "unshared") =>
        ids.flatMap((id) => (gone.get(id) === state ? [moved.get(id) ?? ""] : []));
      const deleted = namesOf("deleted");
      const unshared = namesOf("unshared");
      // By id: two Documents can share a name, and one may go while the other is still read.
      const tracked = new Set(ids.map((id) => moved.get(id) ?? ""));
      const kept = ids.flatMap((id) => (gone.has(id) ? [] : [moved.get(id) ?? ""]));
      const laidOut = ids.flatMap((id) => {
        const file = gone.has(id) ? undefined : files.get(id);
        return file === undefined ? [] : [file];
      });
      return {
        documents: [...new Set([...documents.filter((each) => !tracked.has(each)), ...kept])],
        ...(laidOut.length > 0 && { files: laidOut }),
        ...(deleted.length > 0 && { deleted }),
        ...(unshared.length > 0 && { unshared }),
      };
    },
  };
}

/**
 * Why a conversation's Note has no Documents left to check against, when Documents its files held
 * went while it ran: deleted, else no longer shared. Null when none of them went (#4392).
 */
export function goneDocumentsKey(
  documentsLaidOut: (() => readonly { documentId: string; name: string }[]) | undefined,
  liveDocuments: () => readonly { id: string }[],
  reach: () => ReadonlySet<string>,
): { key: MessageKey; names: string[] } | null {
  const laidOut = documentsLaidOut?.() ?? [];
  if (laidOut.length === 0) return null;
  const live = new Set(liveDocuments().map((each) => each.id));
  const deleted = laidOut.filter((each) => !live.has(each.documentId));
  if (deleted.length > 0) {
    return { key: "agents.check.documentsDeleted", names: deleted.map((each) => each.name) };
  }
  const reached = reach();
  const unshared = laidOut.filter((each) => !reached.has(each.documentId));
  return unshared.length > 0
    ? { key: "agents.check.documentsUnshared", names: unshared.map((each) => each.name) }
    : null;
}

/** Nothing to check a Note against: deleted/walled chosen Documents, empty Folder, or none at all. */
export function noDocumentsRefusal(
  mind: { folderId: string | null },
  say: Pick<CiteSay, "t" | "names">,
  from: {
    omitted: OmittedChosenDocuments | undefined;
    documentsLaidOut: (() => readonly { documentId: string; name: string }[]) | null;
    liveDocuments: () => readonly { id: string }[];
    reach: () => ReadonlySet<string>;
  },
): AgentRefusedError {
  const omitted = omittedChosenNotices(from.omitted, say.t, true);
  const gone =
    from.documentsLaidOut !== null &&
    goneDocumentsKey(from.documentsLaidOut, from.liveDocuments, from.reach);
  return new AgentRefusedError(
    "invalid",
    omitted.length > 0
      ? omitted.join(" ")
      : gone
        ? say.t(gone.key, { documents: say.names(gone.names) })
        : say.t(
            mind.folderId === null
              ? "agents.check.noDocuments.unfiled"
              : "agents.check.noDocuments",
          ),
  );
}
