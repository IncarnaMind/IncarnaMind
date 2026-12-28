import * as Y from "yjs";
import { chosenCitationStyle, citationStyleIn } from "../../shared/mindCitationStyle";
import { isPaperOrBook } from "../../shared/references";
import { outsideWallGateFor, outsideWallOmit } from "../answers/checks/outsideWall";
import { addCitedVersions, type CitedVersions } from "../answers/citedVersions";
import { createCiting } from "../answers/citing";
import type { Document, MindCitationStyle } from "../api";
import { createCitationStyles } from "../citationStyles";
import { InvalidInputError, NotFoundError } from "../errors";
import type { NoteReader } from "../exports/agentWordFiles";
import { isLeftOut } from "../leftOut";
import { mindTextLanguage } from "../mindText";
import { textBlocks } from "../proposals/write";
import { createSuggestions } from "../suggestions";
import type { Stage8 } from "./setupAnswers";

const elementTextContent = (node: Y.XmlElement | Y.XmlText): string =>
  node instanceof Y.XmlText
    ? (node.toDelta() as { insert: unknown }[])
        .map(({ insert }) => (typeof insert === "string" ? insert : ""))
        .join("")
    : node
        .toArray()
        .map((child) =>
          child instanceof Y.XmlText || child instanceof Y.XmlElement
            ? elementTextContent(child)
            : "",
        )
        .join("");

export function setupMindActions(ctx: Stage8) {
  const {
    activity,
    adapters,
    answers,
    bind,
    canvases,
    chat,
    consent,
    content,
    conversations,
    conversationsChanged,
    db,
    documents,
    embedding,
    events,
    late,
    minds,
    mindsChanged,
    now,
    searchDocuments,
    settings,
    tags,
    tagsChanged,
    wall,
    writableMind,
    hasWallOutside,
    mayRecheckIn,
    walledDocument,
    walledFolder,
    walledFolderName,
  } = ctx;
  /** Whether a Mind is the tab shown in a group of one of these windows. */
  const mindShown = (mindId: string | null, windowIds: readonly string[]) =>
    mindId !== null &&
    windowIds.some((windowId) =>
      late.layouts
        .get(windowId)
        .groups.some((group) =>
          group.tabs.some(
            (tab) =>
              tab.id === group.activeTabId &&
              tab.item.kind === "mind" &&
              tab.item.mindId === mindId,
          ),
        ),
    );
  // Suggest as I write (#282): Passages found and quotes checked as Answers do (see ./answers/citing).
  const citing = createCiting({
    search: (query, documentIds, signal, background) =>
      searchDocuments(query, documentIds, signal, { background }),
    citationSource: (passageId) => documents.citationSource(passageId),
    pageTexts: (documentId, contentHash, from, to) =>
      documents.pageTexts(documentId, contentHash, from, to),
  });
  const suggestions = createSuggestions({
    enabled: () => settings.get().user.suggestWhileWriting,
    model: () => settings.get().user.chatModel,
    chat,
    consent,
    citing,
    requireMind: (mindId) => {
      writableMind(mindId);
    },
    safeParagraph: (mindId, blockId, paragraph) => {
      const gate = outsideWallGateFor(mindId, {
        documents,
        hasWallOutside,
        mayRecheckIn,
        walledDocument,
        walledFolder,
        walledFolderName,
      });
      if (!gate) return paragraph;
      if (!blockId) return null;
      return content.read(mindId, (blocks) => {
        const element = textBlocks(blocks).find(
          (line) => line.element.getAttribute("id") === blockId,
        )?.element;
        if (!element || isLeftOut(element) || outsideWallOmit(blocks, gate)?.elements.has(element))
          return null;
        const text = elementTextContent(element);
        return text === paragraph ? text : null;
      });
    },
    wall,
    searchableCount: (documentIds) => documents.searchableCount(documentIds ?? undefined),
    speakersOf: (documentId) => documents.speakersOf(documentId),
    localOnly: () => embedding.localOnly(),
    events,
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    now: () => adapters.now?.() ?? new Date(),
    reportError: (error) => console.error(error),
  });
  const liveDocument = (id: string): Document | undefined => {
    try {
      return documents.get(id);
    } catch (error) {
      if (error instanceof NotFoundError) return undefined;
      throw error;
    }
  };
  // Citation styles (#289): formatted on their own thread, from the Documents' reference records.
  const citationStyles = createCitationStyles({
    folder: adapters.paths.citationStyles,
    document: liveDocument,
  });
  const storedNotes: NoteReader = {
    mind: (mindId) => minds.get(mindId),
    read: (mindId, look) => content.read(mindId, look),
    readSettings: (mindId, look) => content.readSettings(mindId, look),
  };
  const mindStyleAndText = (mindId: string, notes: NoteReader = storedNotes) => {
    const { folderId } = notes.mind(mindId);
    const { written, cited } = notes.read(mindId, (blocks) => {
      const versions: CitedVersions = new Map();
      try {
        addCitedVersions(blocks, versions);
      } catch (error) {
        // The style is chosen from the Documents read so far; the export says what it can't write.
        console.error(`Mind ${mindId}: reading the Documents its Citations cite failed`, error);
      }
      return {
        written: mindTextLanguage(blocks),
        cited: [...versions.keys()],
      };
    });
    const citesWorks = cited.some((id) => isPaperOrBook(liveDocument(id)?.reference ?? null));
    const { language } = settings.get();
    const chineseText = written === "Chinese";
    const context = { language, chineseText, citesWorks };
    const style: MindCitationStyle = notes.readSettings(mindId, (mindSettings) => ({
      style: citationStyleIn(mindSettings, context),
      chosen: chosenCitationStyle(mindSettings) !== null,
      folderDefault: folderId === null ? null : late.library.citationStyle(folderId),
    }));
    return {
      style,
      textLanguage: chineseText ? ("zh-CN" as const) : ("en" as const),
      chineseFonts: chineseText || (written === null && language === "zh-CN"),
    };
  };
  const mindCitationStyle = (mindId: string): MindCitationStyle => mindStyleAndText(mindId).style;
  /** Sends a Document or several to Recently deleted. */
  const removeDocuments = (ids: readonly string[], at: string = now()) => {
    for (const deleted of documents.delete(ids, at)) activity.documentDeleted(deleted);
  };
  /** Documents the User may delete on their own: a Meeting's Transcript goes with its Note (#2528). */
  const deletable = (ids: readonly string[]): readonly string[] => {
    for (const id of ids) {
      if (typeof id === "string" && liveDocument(id)?.meetingMindId) {
        throw new InvalidInputError({ key: "error.transcript.withNote" });
      }
    }
    return ids;
  };
  /**
   * Sends a Mind to Recently deleted; its tabs close. `at`: Undo of a Restore deleting it again.
   * Its Meeting goes with it, stopped first as Stop stops it, and its Transcript Document (#1253).
   */
  bind({ clearMindsFiles: undefined });
  const removeMind = (mindId: unknown, at: string = now(), clearFiles = true) => {
    const recording = typeof mindId === "string" ? late.meetings.liveOf(mindId) : null;
    if (recording) late.stopMeeting(recording.id);
    const { deleted, meetingIds } = db.transaction(() => {
      const mind = minds.delete(mindId, at);
      content.remove(mind.id, at);
      const meeting = late.meetings.deletedWith(mind.id, at);
      removeDocuments(
        meeting.transcripts.filter((id) => liveDocument(id)),
        at,
      );
      return { deleted: mind, meetingIds: meeting.meetingIds };
    });
    late.ownAiConversations.stopMind(deleted.id);
    late.checkItems.stopItemCheck({ kind: "note", mindId: deleted.id }, { keepQueued: true });
    for (const meetingId of meetingIds) late.meetingFill.halt(meetingId);
    content.removed(deleted.id, at);
    mindsChanged();
    late.layouts.closeDeleted();
    return clearFiles ? late.clearMindsFiles?.([deleted.id]) : undefined;
  };
  /** Sends a conversation to Recently deleted; what an Answer being written has is kept, before it goes. */
  const removeConversation = (conversationId: unknown, at: string = now()) => {
    answers.stopConversation(conversations.get(conversationId).id);
    conversations.delete(conversationId, at);
    conversationsChanged();
  };
  /** Sends a Folder and the Folders inside it to Recently deleted; what they held goes to Not in a Folder. */
  const removeFolder = (id: unknown, at: string = now()) => {
    const { canvasesLeft, ...deletion } = db.transaction(() => {
      const folder = late.library.folder(id);
      const leftMinds: Record<string, string[]> = {};
      const leftConversations: Record<string, string[]> = {};
      const leftCanvases: Record<string, string[]> = {};
      const mindIds: string[] = [];
      const conversationIds: string[] = [];
      let canvasesLeft = false;
      for (const folderId of late.library.subtree(folder.id)) {
        const left = minds.leaveFolder(folderId);
        const leftChats = conversations.leaveFolder(folderId);
        const leftPages = canvases.leaveFolder(folderId);
        leftMinds[folderId] = left.map((mind) => mind.id);
        leftConversations[folderId] = leftChats.map((conversation) => conversation.id);
        leftCanvases[folderId] = leftPages.map((canvas) => canvas.id);
        mindIds.push(...left.filter((item) => item.live).map((item) => item.id));
        conversationIds.push(...leftChats.filter((item) => item.live).map((item) => item.id));
        canvasesLeft ||= leftPages.some((canvas) => canvas.live);
      }
      const { assignments } = late.library.delete(
        folder.id,
        { minds: leftMinds, conversations: leftConversations, canvases: leftCanvases },
        at,
      );
      return { assignments, mindIds, conversationIds, canvasesLeft };
    });
    if (deletion.mindIds.length > 0) mindsChanged();
    if (deletion.conversationIds.length > 0) conversationsChanged();
    if (canvasesLeft) canvases.announce();
    return deletion;
  };
  /** Sends a Canvas to Recently deleted (#3406); its tabs close in every window, as a Mind's do. */
  const removeCanvas = (canvasId: unknown, at: string = now()) => {
    canvases.remove(typeof canvasId === "string" ? canvasId : "", at);
    late.layouts.closeDeleted();
  };
  /** Sends a Tag to Recently deleted. */
  const removeTag = (tagId: unknown, at: string = now()) => {
    const documentIds = tags.delete(tagId, at);
    // Tags first, so a listener filtering by the deleted Tag hears it's gone before it refreshes.
    tagsChanged();
    late.announceTagged(documentIds);
  };
  return {
    citationStyles,
    citing,
    deletable,
    liveDocument,
    mindCitationStyle,
    mindShown,
    mindStyleAndText,
    removeCanvas,
    removeConversation,
    removeDocuments,
    removeFolder,
    removeMind,
    removeTag,
    storedNotes,
    suggestions,
  };
}

export type Stage9 = Stage8 & ReturnType<typeof setupMindActions>;
