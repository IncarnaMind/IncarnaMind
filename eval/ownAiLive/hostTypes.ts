import type {
  AgentClientId,
  AgentPairing,
  Document,
  MindContentSnapshot,
  NoteAnswer,
  NoteRequestInput,
  NoteRequestStart,
  NoteTurnEvent,
} from "../../src/core/api";

export interface LiveCoreHost {
  addDocuments(paths: string[]): Promise<string[]>;
  listDocuments(): Promise<Document[]>;
  createFolder(name: string): Promise<string>;
  assignDocumentGroup(documentId: string, folderId: string): Promise<void>;
  setAgentsEnabled(enabled: boolean): Promise<void>;
  setOwnAiProgram(client: AgentClientId, enabled: boolean): Promise<void>;
  setCustomAcpCommand(command: string): Promise<void>;
  listNoteAgents(mindId: string): Promise<AgentPairing[]>;
  createMind(title: string, folderId: string): Promise<string>;
  askInNote(input: NoteRequestInput): Promise<NoteRequestStart>;
  answerInNote(conversationId: string, questionId: string, answer: NoteAnswer): Promise<void>;
  noteTurnNow(conversationId: string): Promise<NoteTurnEvent | null>;
  readMindSnapshot(mindId: string): Promise<MindContentSnapshot | null>;
  applyMindUpdate(mindId: string, update: Uint8Array): Promise<void>;
  onNoteTurn(listener: (event: NoteTurnEvent) => void): Promise<() => void>;
  close(): Promise<void>;
}
