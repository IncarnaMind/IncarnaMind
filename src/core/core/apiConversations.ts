import { isListedMind } from "../../shared/listedMinds";
import { mindName } from "../../shared/naming";
import type { Mind, MindContentSnapshot } from "../api";
import { closestMatches } from "../closestMatches";
import { InvalidInputError, NotFoundError } from "../errors";
import { linesUnderName, lineUnderName } from "../mindIndex";
import { parseReference } from "../references";
import { parseSearchScope } from "../scope";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiConversations(
  ctx: Stage36,
): Pick<
  Core,
  | "countScopeDocuments"
  | "checkReach"
  | "stopConversationAnswer"
  | "checkAnswerAgain"
  | "estimateAnswerCheck"
  | "listConversations"
  | "getConversation"
  | "searchConversations"
  | "searchNoteConversations"
  | "searchMinds"
  | "listMindSnippets"
  | "readMindPreviews"
  | "readMindContents"
  | "upgradeKeywordIndex"
  | "fillTextFingerprints"
  | "searchDocumentText"
  | "searchClosest"
  | "renameConversation"
  | "deleteConversation"
  | "resolveReference"
  | "applyAskedChanges"
  | "undoAskedChanges"
  | "redoAskedChanges"
  | "undoAgentChange"
  | "redoAgentChange"
  | "claimAgentChange"
  | "releaseAskedChanges"
  | "addToNote"
  | "undoAddToNote"
  | "listNoteConversations"
> {
  const {
    agentChanges,
    answers,
    askedChanges,
    conversations,
    conversationsChanged,
    db,
    documents,
    examples,
    hosted,
    listedMinds,
    mindIndex,
    mindSnapshots,
    minds,
    noModelForChecks,
    noteAdding,
    noteConversationSearch,
    noteConversations,
    reframed,
    removeConversation,
    scopeDocuments,
    versionsFor,
  } = ctx;
  return {
    countScopeDocuments: async (scope) =>
      documents.searchableCount(scopeDocuments(parseSearchScope(scope)) ?? undefined),
    checkReach: async (mindId) =>
      typeof mindId === "string" && (await noModelForChecks())
        ? await hosted.reachOf(mindId)
        : null,
    stopConversationAnswer: async (input) => answers.stopInConversation(input),
    checkAnswerAgain: (input) => answers.checkAnswerAgain(input),
    estimateAnswerCheck: (input) => answers.estimateAnswerCheck(input),
    listConversations: async (options) => conversations.list(options),
    getConversation: async (conversationId) => conversations.content(conversationId),
    searchConversations: async (query) => conversations.search(query),
    searchNoteConversations: async (query) => noteConversationSearch.search(query),
    searchMinds: async (query) => {
      const unlisted = new Set(
        listedMinds()
          .filter((mind) => !isListedMind(mind))
          .map((mind) => mind.id),
      );
      return mindIndex.search(query).filter((match) => !unlisted.has(match.mindId));
    },
    listMindSnippets: async () => {
      const leading = mindIndex.leadingLines();
      return minds.list().flatMap((mind) => {
        const text = lineUnderName(leading.get(mind.id) ?? [], mindName(mind));
        return text ? [{ mindId: mind.id, text }] : [];
      });
    },
    readMindPreviews: async (mindIds) => {
      if (!Array.isArray(mindIds)) {
        throw new InvalidInputError("A list of Note ids must be an array.");
      }
      const unique: string[] = [];
      const seen = new Set<string>();
      for (const mindId of mindIds) {
        if (typeof mindId !== "string") {
          throw new InvalidInputError("A Note id must be text.");
        }
        if (!seen.has(mindId)) {
          seen.add(mindId);
          unique.push(mindId);
        }
      }
      const leading = mindIndex.leadingLinesFor(unique);
      const byId = new Map(minds.list().map((mind) => [mind.id, mind]));
      return unique.flatMap((mindId) => {
        const mind = byId.get(mindId);
        if (!mind) return [];
        const lines = linesUnderName(leading.get(mindId) ?? [], mindName(mind));
        const text = lines.map((each) => each.text).join("\n");
        return text ? [{ mindId, text }] : [];
      });
    },
    readMindContents: async (mindIds) => {
      if (!Array.isArray(mindIds)) {
        throw new InvalidInputError("A list of Note ids must be an array.");
      }
      const found: MindContentSnapshot[] = [];
      for (const mindId of mindIds) {
        if (typeof mindId !== "string") {
          throw new InvalidInputError("A Note id must be text.");
        }
        let mind: Mind;
        try {
          mind = minds.get(mindId);
        } catch (error) {
          // A Mind deleted since Home listed it has no state to show; anything else is real.
          if (error instanceof NotFoundError) {
            mindSnapshots.forget(mindId);
            continue;
          }
          throw error;
        }
        const snapshot = await mindSnapshots.read(mindId, () => ({
          versions: versionsFor(mind.id),
          folderId: mind.folderId,
        }));
        found.push({ ...snapshot, judged: reframed.of(mindId) });
      }
      return found;
    },
    upgradeKeywordIndex: () => documents.upgradeKeywordIndex(),
    fillTextFingerprints: () => documents.fillTextFingerprints(),
    // The Library lists the examples until the User has a Document of their own (#1942), so a first
    // search looks in them; from the first Document of the User's own on, they are left out before
    // the search's limit, so they never take one of its places.
    searchDocumentText: async (query, options) => {
      const example = examples.made().documentIds;
      const own = documents.hasDocumentOutside(example);
      return documents.searchText(query, {
        ...options,
        ...(own ? { excludeDocumentIds: example } : {}),
      });
    },
    searchClosest: async (query) => {
      if (typeof query !== "string") throw new InvalidInputError({ key: "error.search.query" });
      mindIndex.readChanged();
      const listed = new Set(
        listedMinds()
          .filter(isListedMind)
          .map((mind) => mind.id),
      );
      const example = examples.made().documentIds;
      return closestMatches(db, query, {
        listed,
        excludeDocumentIds: documents.hasDocumentOutside(example) ? example : [],
        saidAt: documents.saidAt,
      });
    },
    renameConversation: async (conversationId, title) => {
      const conversation = conversations.rename(conversationId, title);
      conversationsChanged();
      return conversation;
    },
    deleteConversation: async (conversationId) => removeConversation(conversationId),
    resolveReference: async (input) => {
      const reference = parseReference(input);
      if (!reference) throw new InvalidInputError("That isn't a reference IncarnaMind can follow.");
      const found =
        reference.artifactKind === "mind"
          ? minds.locate(reference.artifactId)
          : conversations.locate(reference.artifactId, reference.anchor.messageId);
      if (!found) return { status: "gone", reference };
      return found.deletedAt === null
        ? { status: "available", reference, name: found.name }
        : { status: "deleted", reference, name: found.name, deletedAt: found.deletedAt };
    },
    applyAskedChanges: async (input) => askedChanges.apply(input),
    undoAskedChanges: async (undoId) => askedChanges.undo(undoId),
    redoAskedChanges: async (undoId) => askedChanges.redo(undoId),
    undoAgentChange: async (step) => agentChanges.undo(step),
    redoAgentChange: async (step) => agentChanges.redo(step),
    claimAgentChange: async (step) => agentChanges.claim(step),
    releaseAskedChanges: async (undoId) => askedChanges.release(undoId),
    addToNote: (input) => noteAdding.add(input),
    undoAddToNote: async (input) => noteAdding.undo(input),
    listNoteConversations: async () => noteConversations.list(),
  };
}
