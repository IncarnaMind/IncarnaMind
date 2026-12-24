import type {
  AddedLinkedFolder,
  AgentClientId,
  AgentPairing,
  AskAgentInput,
  AskAgentResult,
  CheckDoc,
  CheckItem,
  CheckItemInput,
  CheckItemStart,
  CheckSentencesInput,
  CheckSentencesResult,
  Document,
  DocumentText,
  MindContentSnapshot,
  NoteAnswer,
  NoteDraftEvent,
  NoteMode,
  NoteModels,
  NoteRequestInput,
  NoteRequestStart,
  NoteTurnEvent,
  OwnAiCheckEnd,
  OwnAiCheckProgress,
  PassageSearchResult,
  RecheckCitationInput,
  RecheckResult,
  SearchPassagesOptions,
  SearchScope,
  Skill,
  SkillSaveResult,
} from "../../src/core/api";

export type LiveConversationMode = "asks" | "acts";

export const toNoteMode = (mode: LiveConversationMode): NoteMode =>
  mode === "acts" ? "auto" : "default";

/**
 * Applies a Note conversation mode and verifies the core accepted it.
 * `noteModels()` omits `offeredModes` when all `NOTE_MODES` are offered (only populating it for a
 * strict subset), so checking `chosen && mode === noteMode` after `chooseNoteMode` distinguishes
 * programs that offer all modes from programs with `choosesModes === false`.
 */
export async function applyVerifiedNoteMode(
  host: Pick<LiveCoreHost, "noteModels" | "chooseNoteMode">,
  mindId: string,
  programId: string,
  mode: LiveConversationMode,
  noteMode: NoteMode,
  initialModelInfo?: NoteModels,
): Promise<NoteModels> {
  const before = initialModelInfo ?? (await host.noteModels(mindId, null));
  if (before.offeredModes !== undefined && !before.offeredModes.includes(noteMode)) {
    throw new Error(
      `--mode ${mode} is not supported by ${programId} (offered modes: ${before.offeredModes.join(", ") || "none"}).`,
    );
  }
  await host.chooseNoteMode(mindId, null, noteMode);
  const after = await host.noteModels(mindId, null);
  if (!after.chosen || after.mode !== noteMode) {
    throw new Error(
      `--mode ${mode} is not supported by ${programId} (program does not accept conversation mode "${noteMode}").`,
    );
  }
  return after;
}

/** A line of a seeded meeting: "me" on the microphone, a voice's number on the other side. */
export interface SpokenLine {
  voice: "me" | number;
  text: string;
  startMs: number;
  endMs: number;
}

export interface LiveCoreHost {
  addDocuments(paths: string[], options?: { groupId?: string }): Promise<string[]>;
  addLinkedFolder(path: string): Promise<AddedLinkedFolder>;
  listDocuments(): Promise<Document[]>;
  readDocumentText(documentId: string): Promise<DocumentText>;
  recheckCitation(input: RecheckCitationInput): Promise<RecheckResult>;
  createFolder(name: string): Promise<string>;
  assignDocumentGroup(documentId: string, folderId: string): Promise<void>;
  setAgentsEnabled(enabled: boolean): Promise<void>;
  setOwnAiProgram(client: AgentClientId, enabled: boolean): Promise<void>;
  connectAgent?(input: {
    name: string;
    client: AgentClientId;
    folderIds: string[];
    propose: boolean;
  }): Promise<{ pairing: AgentPairing }>;
  setCustomAcpCommand(command: string): Promise<void>;
  listNoteAgents(mindId: string): Promise<AgentPairing[]>;
  noteModels(mindId: string, conversationId?: string | null): Promise<NoteModels>;
  createMind(title: string, folderId: string | null, scope?: SearchScope | null): Promise<string>;
  chooseNoteMode(
    mindId: string,
    conversationId: string | null,
    mode: NoteMode | null,
  ): Promise<void>;
  chooseNoteModel(
    mindId: string,
    conversationId: string | null,
    model: string | null,
  ): Promise<void>;
  /** The interface language, which the words of a pressed Check follow. */
  setLanguage(language: "en" | "zh-CN"): Promise<void>;
  askInNote(input: NoteRequestInput): Promise<NoteRequestStart>;
  stopInNote(conversationIdOrMindId: string): Promise<void>;
  answerInNote(conversationId: string, questionId: string, answer: NoteAnswer): Promise<void>;
  noteTurnNow(conversationId: string): Promise<NoteTurnEvent | null>;
  readMindSnapshot(mindId: string): Promise<MindContentSnapshot | null>;
  /** The newest version's check document of a file, as Yjs state; null when never checked. */
  readFileCheckState(documentId: string): Promise<Uint8Array | null>;
  applyMindUpdate(mindId: string, update: Uint8Array): Promise<void>;
  onNoteTurn(listener: (event: NoteTurnEvent) => void): Promise<() => void>;
  onNoteDraft?(listener: (event: NoteDraftEvent) => void): Promise<() => void>;
  searchPassages(query: string, options?: SearchPassagesOptions): Promise<PassageSearchResult[]>;
  checkItem(input: CheckItemInput): Promise<CheckItemStart>;
  readCheckDoc?(item: Extract<CheckItem, { kind: "file" | "canvas" }>): Promise<CheckDoc | null>;
  askAgent?(input: AskAgentInput): Promise<AskAgentResult>;
  stopItemCheck?(item: CheckItem): Promise<void>;
  checkSentences(input: CheckSentencesInput): Promise<CheckSentencesResult>;
  cancelCheck(requestId: string): Promise<void>;
  onOwnCheck(listener: (end: OwnAiCheckEnd) => void): Promise<() => void>;
  onOwnCheckProgress?(listener: (progress: OwnAiCheckProgress) => void): Promise<() => void>;
  onMindUpdate?(listener: (event: { mindId: string }) => void): Promise<() => void>;
  listSkills?(): Promise<Skill[]>;
  createSkill?(input: {
    name: string;
    description: string;
    steps: string;
    meetingTemplate?: boolean;
  }): Promise<SkillSaveResult>;
  seedStoppedMeeting?(input: {
    folderId: string;
    lines: readonly string[];
    theirLines?: readonly string[];
    /**
     * Exactly one Transcript line for each line given, the User's and theirs in turn, a second
     * of speech each, for meetings of hundreds of lines (#4341).
     */
    inTurn?: boolean;
    /**
     * Said as timed, one Transcript line for each, in place of `lines`; the voices told apart as
     * given where the host was opened with `tellSpeakersApart` (#3602).
     */
    spoken?: readonly SpokenLine[];
  }): Promise<{ meetingId: string; mindId: string; transcriptDocumentId: string }>;
  setMeetingWriteupTemplate?(meetingId: string, templateId: string | null): Promise<unknown>;
  close(): Promise<void>;
}

/**
 * The Note's Check pressed as the window's button presses it (`checkItem`): on a program with no
 * background Check it asks in the Note's conversation (#4343). The turn it asked in, or why not.
 */
export async function pressNoteCheck(
  host: Pick<LiveCoreHost, "checkItem" | "chooseNoteMode" | "chooseNoteModel">,
  mindId: string,
  pairingId: string,
  choice: { mode?: NoteMode; model?: string | null } = {},
): Promise<
  { kind: "started"; conversationId: string; turnId: string } | { kind: "error"; error: string }
> {
  if (choice.mode !== undefined) await host.chooseNoteMode(mindId, null, choice.mode);
  if (choice.model) await host.chooseNoteModel(mindId, null, choice.model);
  const start = await host.checkItem({ item: { kind: "note", mindId }, pairingId });
  if (start.kind === "own-ai" && start.start.kind === "started") {
    const { conversationId, turnId } = start.start;
    if (conversationId && turnId) return { kind: "started", conversationId, turnId };
  }
  return {
    kind: "error",
    error: `Check did not ask in the Note's conversation: ${JSON.stringify(start)}`,
  };
}
