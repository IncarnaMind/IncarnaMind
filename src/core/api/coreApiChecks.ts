import type {
  CheckDoc,
  CheckItem,
  CheckItemInput,
  CheckItemStart,
  CheckItemState,
  ConfirmCheckQuoteInput,
  EditFileAsNoteResult,
  FixedSince,
  PictureNotRead,
} from "../answers/checks/itemTypes";
import type { ConsentRequest, DataFlowStatus, RegisteredDataFlow } from "../dataFlowTypes";
import type { UiUsageEvent } from "../usageEvents";
import type {
  AnswerWithPlanModelInput,
  ChatGptPlanStatus,
  ChatGptSignInResult,
  ChatGptSignOutResult,
  ChatModelGroup,
  ChatReadiness,
  ClaudeAccountStatus,
  ClaudeSignInResult,
  CopilotProfileId,
  CopilotStatus,
  CostSummary,
  ModelRoles,
  PastedAddressResult,
  RunEstimate,
  RunEstimateInput,
  SetChatModelInMenuInput,
} from "./accounts";
import type { AgentPairing } from "./agents";
import type { CheckClaimInput, ClaimCheckResult } from "./answerEvents";
import type { AgentOpened } from "./canvases";
import type {
  CheckContradictionsResult,
  CheckMindResult,
  CheckSentencesResult,
  ContradictionCheckPlan,
  FindMindClaimsResult,
  MindCheckPlan,
} from "./checkRuns";
import type { FigureSchedule, FigureScheduleChange, JudgedWithNow } from "./claimChecks";
import type {
  ConnectionTestResult,
  CopilotSignInResult,
  DataFlowId,
  DetectLocalServerInput,
  LocalServerStatus,
  OllamaStatus,
  ProviderTestResult,
  SecretStorageStatus,
  SelectOllamaInput,
} from "./consent";
import type {
  ChooseRecordCiteSourceInput,
  EditWithAiInput,
  EditWithAiResult,
  RegenerateProposalInput,
  SuggestionRequest,
  SuggestionStatus,
} from "./editActions";
import type { SavedExport } from "./exports";
import type {
  CheckContradictionsInput,
  CheckMindInput,
  CheckMindMode,
  CheckSentencesInput,
  ChooseRecordCiteSourceResult,
  DocumentsAddedSince,
  HoldMindCheckInput,
  SuggestionOutcome,
  WaitForCheckDocumentsInput,
} from "./mindChecks";
import type { Mind } from "./minds";
import type {
  AiUseCleared,
  AiUseEntry,
  AiUseStatus,
  NetworkTraffic,
  PrivacySettings,
  PrivacySettingsPatch,
  RecordAiUseInput,
} from "./privacy";
import type {
  ChatProvider,
  NoteModelPick,
  NoteModelPicks,
  SaveChatProviderInput,
  TestChatConnectionInput,
} from "./providers";

export interface ChecksCoreApi {
  listChatProviders(): Promise<ChatProvider[]>;
  /**
   * Saves a chat provider (its key goes to the keychain, never the database)
   * and makes `modelId` on it the default chat model. Saving the same kind and
   * server again updates the existing provider.
   */
  saveChatProvider(input: SaveChatProviderInput): Promise<ChatProvider>;
  /** Removes a provider and its key. If it held the default model, there is none afterwards. */
  deleteChatProvider(id: string): Promise<void>;
  /** Makes one small real request. A cloud provider's data flow needs consent first. */
  testChatConnection(input: TestChatConnectionInput): Promise<ConnectionTestResult>;
  /**
   * Asks a saved provider for its model list, then sends one word to its quick-tasks
   * model. Neither goes in Local mode; both need the chat flow allowed, which asks the User.
   */
  testChatProvider(providerId: string): Promise<ProviderTestResult>;
  getModelRoles(): Promise<ModelRoles>;
  getChatReadiness(): Promise<ChatReadiness>;
  /**
   * The models a Question's model picker offers: for each saved provider, the
   * models it lists and its default model. Providers are asked without sending
   * any User content, and a cloud one only once the User has allowed the chat
   * flow to it. A provider that isn't asked, or can't be reached, offers its default.
   */
  listChatModels(): Promise<ChatModelGroup[]>;
  /**
   * Puts a model id in a provider's model menu, or takes one out of it, the
   * provider's own included. Any id can be added, listed by the provider or not.
   */
  setChatModelInMenu(input: SetChatModelInMenuInput): Promise<void>;
  /**
   * Live Notes that still have an own model pick from an earlier version on a saved service that
   * differs from the Settings model, grouped by model (#4902). Read in slices.
   */
  listNoteModelPicks(): Promise<NoteModelPicks>;
  /**
   * Forgets the given per-Note model picks (or all currently eligible ones when omitted), leaving
   * untouched any Note whose pick changed in between, and returns what it forgot (#4902).
   */
  forgetNoteModelPicks(expected?: NoteModelPick[]): Promise<NoteModelPick[]>;
  /**
   * Puts forgotten per-Note model picks back for Undo, leaving untouched any Note whose pick
   * changed in between, and returns what it restored (#4902).
   */
  restoreNoteModelPicks(picks: NoteModelPick[]): Promise<NoteModelPick[]>;
  /**
   * This month's cost so far, for Settings: what requests billed per token
   * cost, settled and still reserved, and each provider's use. Recorded on
   * this computer only.
   */
  getCostSummary(): Promise<CostSummary>;
  /**
   * The estimate shown before a large run (comparison tables, verify,
   * contradiction watch, Enhance): for a model billed per token, its calls,
   * tokens and price; for a plan or a model on this computer, nothing.
   */
  estimateRun(input: RunEstimateInput): Promise<RunEstimate>;
  /**
   * At a pause at the end of a paragraph: how it may go on, from the
   * Documents of `scope`, with a checked Citation (#282). The paragraph's end
   * is searched as an Answer's Question is; only when the best Passage
   * matches it strongly is the default chat model asked, with the paragraph
   * and up to 8 Passages, and only once the User has allowed the
   * "suggestions" flow to its service (never asked here: see
   * `updateSettings`); in local mode, only a model on this computer. A
   * suggestion is given only when its quote is found in the Passage it
   * cites. A new request cancels the one before.
   */
  suggestNext(request: SuggestionRequest): Promise<SuggestionOutcome>;
  /** Cancels a suggestion request: it gives "none". Cancelling one that ended does nothing. */
  cancelSuggestion(requestId: string): Promise<void>;
  /**
   * The User accepted a suggestion into its Mind: counted for today, and
   * pushed as "suggestion.accepted". `characters`: how much of it they took.
   */
  acceptSuggestion(input: { suggestionId: string; characters: number }): Promise<void>;
  /** Today's counts, and why suggestions can't be made now. */
  getSuggestionStatus(): Promise<SuggestionStatus>;
  /**
   * Edit with AI (#93): asks the model to change the selected text as
   * `action` says, and writes what it gives back into the Mind as Proposals
   * waiting for the User to accept or reject, never as an edit. Citations the
   * new text keeps stay, checked again; one it would drop stays in a Proposal
   * for the User to review. Sends on the "edits" flow once the User allows it
   * for the model's service; in local mode only a model on this computer is
   * used. Pushes the Proposals as a "mind.update", like any edit.
   */
  editWithAi(input: EditWithAiInput): Promise<EditWithAiResult>;
  /**
   * Makes a change from Edit with AI again (#94), usually one out of date:
   * rejects it and asks the model again, as that request asked, for the text
   * it covered as it is now, the User's edits included. What comes back are
   * new Proposals, written as `editWithAi` writes them; when the model gives
   * the text back as it is, the change just goes ("unchanged"). If the model
   * fails or is stopped, the change stays. Not for changes from other
   * requests.
   */
  regenerateProposal(input: RegenerateProposalInput): Promise<EditWithAiResult>;
  /** Stops an Edit with AI request: it gives "cancelled". Stopping one that ended does nothing. */
  cancelEdit(requestId: string): Promise<void>;
  /** Says whether an edit waiting on its estimate (`EditAsk`) goes on, or stops (#2348). */
  respondToEditAsk(input: { requestId: string; accept: boolean }): Promise<void>;
  /**
   * Check against Documents (#96): checks each sentence the
   * selection touches against the Mind's Folder (or every Document), one at a
   * time, with `checkClaim`. Each sentence gets a `CLAIM_CHECK_MARK` at once,
   * "checking", then its result, pushed as a "mind.update" like any edit.
   * Sends on the "checks" flow once the User allows it for the model's
   * service; in local mode only a model on this computer is used.
   */
  checkSentences(input: CheckSentencesInput): Promise<CheckSentencesResult>;
  /** Stops a `checkSentences` request: it gives "cancelled". Stopping one that ended does nothing. */
  cancelCheck(requestId: string): Promise<void>;
  /**
   * The claim-check function (#96): checks one claim against the Documents
   * in a check Run, which is offered the Documents' search and `cite` only
   * (ADR-0013), searching as `searchEvidence` does. A model that refuses,
   * fails or gives no verdict leaves it "not-checked" with the reason.
   * Sends on the "checks" flow, as `checkSentences` does.
   */
  checkClaim(input: CheckClaimInput): Promise<ClaimCheckResult>;
  chooseRecordCiteSource(input: ChooseRecordCiteSourceInput): Promise<ChooseRecordCiteSourceResult>;
  /**
   * The one Check (#4170), for a Note, a file's version or a reply: decides who checks it and where
   * its result is kept. IncarnaMind's own model when one is set up (a file's check runs here, one
   * press, finding its claims and checking them; a Note's and a reply's are the window's to start),
   * else the User's own AI in the background, else the window asks the connected AI. A file's
   * result is kept with its version, never in a Note, and a file is never evidence in its own check.
   */
  checkItem(input: CheckItemInput): Promise<CheckItemStart>;
  /** Stops the check running on the item, whoever runs it: what is done stays. */
  stopItemCheck(item: CheckItem): Promise<void>;
  /**
   * The User's own AIs that can check the item now, connected and allowed to read it, one a program
   * in Settings' order: who else to press Check on when one can't (#4995).
   */
  listItemCheckers(item: Exclude<CheckItem, { kind: "reply" }>): Promise<AgentPairing[]>;
  /** Where each item's check stands, the one count every list shows (#4170). */
  checkStates(items: readonly CheckItem[]): Promise<CheckItemState[]>;
  /** A file's or a Canvas's version's check document, a file's current one when no hash is given; null when it has none. */
  readCheckDoc(item: Extract<CheckItem, { kind: "file" | "canvas" }>): Promise<CheckDoc | null>;
  /**
   * What a checked version of a file fixed of the lines that needed a look in the one checked
   * before it (#5002); null when either wasn't checked, or none needed one.
   */
  fixedSince(item: Extract<CheckItem, { kind: "file" }>): Promise<FixedSince | null>;
  /**
   * Keeps the User's word that a quote of a scan matches its page, or takes it back, with the
   * file's check that waits on it (#5038): the verdict it was given then stands, and nothing is
   * sent. False when that check no longer waits on the quote, as after a newer one.
   */
  confirmCheckQuote(input: ConfirmCheckQuoteInput): Promise<boolean>;
  /**
   * For a check of a Note or a file that found nothing, a large picture in one of the Documents it
   * was given that it didn't look at, which may hold the answer (#5038); null when there is none.
   */
  pictureNotRead(input: { targetId: string; checkId: string }): Promise<PictureNotRead | null>;
  /**
   * Edit as a note (#4956): a Word file's version whose Check was pressed as a Note in the file's
   * Folder, every result it has on its sentence, or the Note already made of it. Sends nothing.
   */
  editFileAsNote(item: Extract<CheckItem, { kind: "file" }>): Promise<EditFileAsNoteResult>;
  /**
   * What "Check for contradictions" would check in a Mind (#112): its cited
   * sentences, or why there is nothing to check. Sends nothing.
   */
  planContradictionCheck(mindId: string): Promise<ContradictionCheckPlan>;
  /**
   * Contradiction watch (#112): checks each cited sentence of a Mind against
   * the other Documents in its Folder, the Documents it cites and IncarnaMind's
   * own files left out, with `checkClaim`. A contradicted sentence gets a
   * "contradiction-watch" `CLAIM_CHECK_MARK`; any such mark on the others goes.
   * A new version of a Document in a Folder starts the same check, in the
   * background, for the Folder's Minds, when the User allowed the "checks"
   * flow for the model's service (`ContradictionWatchRun`). `cancelCheck` stops it.
   */
  checkContradictions(input: CheckContradictionsInput): Promise<CheckContradictionsResult>;
  /**
   * What "Check this Mind" (#737) would send in `mode`, against the Mind's
   * Folder or, with `allDocuments`, every Document; or why there is nothing
   * to check. Sends nothing. In "changed" mode the checks that couldn't be
   * made count as changed. With `figureIds`, what a run of those figures
   * would send: the sentences that hold them, counted for its estimate.
   * With `blockIds`, what a run of those Blocks alone would send, a write's.
   */
  planMindCheck(
    mindId: string,
    mode: CheckMindMode,
    allDocuments?: boolean,
    figureIds?: string[],
    blockIds?: string[],
  ): Promise<MindCheckPlan>;
  /**
   * Keeps a Note for one Check from its planning until it runs or `cancelCheck` drops it
   * (#2240), so a second window's Check is refused before it plans and asks. False: another
   * request keeps it.
   */
  holdMindCheck(input: HoldMindCheckInput): Promise<boolean>;
  /**
   * Waits, for a Check that holds the Note, until none of the Documents it is checked against is
   * still being read for the first time (#3906), or for two minutes at most: what was read by
   * then is checked. True once it may go on; false when `cancelCheck` stopped it, its window
   * went, or IncarnaMind closed. Sends nothing.
   */
  waitForCheckDocuments(input: WaitForCheckDocumentsInput): Promise<boolean>;
  /**
   * The first step of "Check this Mind" (#973): the model names the claims
   * among the sentences `checkMind` would send, so the ask before the run
   * counts and prices them exactly. What it named is kept, and `checkMind`
   * doesn't send those sentences to be sorted again. `cancelCheck` stops it.
   */
  findMindClaims(input: CheckMindInput): Promise<FindMindClaimsResult>;
  /**
   * "Check this Mind" (#737): the model names the claims among the Mind's
   * sentences, leaving out headings, questions and the User's own opinions,
   * then each claim is checked as Check against Documents checks it, against
   * the Mind's Folder (or every Document). In "changed" mode only the checks
   * that need a re-check or couldn't be made, and the sentences never checked
   * since, are sent. In "all" mode a sentence with a check is checked again,
   * and neither it nor a skipped one is sent to the model to be named again.
   * Each claim gets its mark at once, then its result; a cloud model checks a
   * few at once, and the monthly cap or a plan's limit stops the run. Records
   * the run in the Mind (`MindCheckRun`). `cancelCheck` stops it.
   */
  checkMind(input: CheckMindInput): Promise<CheckMindResult>;
  /**
   * The version of the Library's own lists as the Note's check counts them (#2525): what the
   * window compares with the version a check that counted them kept. Sends nothing.
   */
  libraryListsVersion(mindId: string): Promise<string>;
  /** The current Note’s figures, projected from its one Check and saved evidence. */
  getFigureSchedule(mindId: string): Promise<FigureSchedule>;
  /**
   * `getFigureSchedule` as a change to the schedule `since` names, one this call gave before:
   * the rows that differ, so the window asks again after every change without the whole
   * schedule crossing over. The whole schedule once the core no longer keeps that one.
   */
  getFigureScheduleChange(mindId: string, since: string | null): Promise<FigureScheduleChange>;
  /** See `JudgedWithNow`: one source of it for the window, so its page reads each result as the core does. */
  judgedWithNow(mindId: string): Promise<JudgedWithNow>;
  saveFigureScheduleExport(mindId: string): Promise<SavedExport>;
  /** The Mind's checks that Documents added since could change, with those Documents (#993). Sends nothing. */
  documentsAddedSinceChecks(mindId: string): Promise<DocumentsAddedSince[]>;
  /**
   * What an app link handed to IncarnaMind before this window loaded names (ADR-0033), for the
   * window to open in front in place of Home; null for none. Once a window has asked, links are
   * shown as they come (`agents.opened`).
   */
  takeLinked(): Promise<AgentOpened["item"] | null>;
  getSecretStorage(): Promise<SecretStorageStatus>;
  /** The User accepts storing keys without keyring protection on this device. */
  acceptPlainTextSecretStorage(): Promise<SecretStorageStatus>;
  /** Looks for Ollama, on its default local port unless another URL is given. */
  detectOllama(input?: { baseUrl?: string }): Promise<OllamaStatus>;
  /** Looks for a preset's server on this computer at its address, and lists its models. */
  detectLocalServer(input: DetectLocalServerInput): Promise<LocalServerStatus>;
  /**
   * Opens Ollama's app and waits, for up to twenty seconds, until Ollama answers; resolves with
   * what `detectOllama` then finds. Rejects when the app can't be opened from here.
   */
  openOllama(input?: { baseUrl?: string }): Promise<OllamaStatus>;
  /**
   * One click "use local models": pulls the model if needed (progress arrives as
   * "ollama.pullProgress" events), saves Ollama as a provider and makes the model the default.
   */
  selectOllama(input?: SelectOllamaInput): Promise<ChatProvider>;
  /** The ChatGPT plan provider: the sign-in, the account's models and their limits this session. */
  getChatGptPlan(): Promise<ChatGptPlanStatus>;
  /**
   * The User clicked "Answer with {model}" on an Answer the plan's limit
   * stopped: Questions for that model (or for the one it stands in for) go
   * to `modelId` until its limit resets. Nothing else ever switches model.
   */
  answerWithPlanModel(input: AnswerWithPlanModelInput): Promise<ChatGptPlanStatus>;
  /** The User chose a model in the chip: Questions no longer go to a stand-in. */
  endPlanStandIn(): Promise<ChatGptPlanStatus>;
  /**
   * "Continue with ChatGPT": opens Sign in with ChatGPT in the User's
   * browser and waits, for a few minutes at most, until they finish.
   * Starting again cancels a sign-in still waiting. `anotherAccount` signs in
   * to a different ChatGPT account than the one this device used before.
   * `replaceUnreadable` is the User's answer to a sign-in that can't be read:
   * sign in again, and replace it only once that completes. Signing in doesn't
   * choose a model: `saveChatProvider` does.
   */
  signInToChatGpt(input?: {
    anotherAccount?: boolean;
    replaceUnreadable?: boolean;
  }): Promise<ChatGptSignInResult>;
  /** Stops waiting for a browser sign-in. */
  cancelChatGptSignIn(): Promise<void>;
  /** Opens the waiting sign-in's page in the browser again; false when none is waiting. */
  reopenChatGptSignIn(): Promise<boolean>;
  /**
   * Ends the ChatGPT sign-in at OpenAI and deletes its tokens from this
   * device. A saved ChatGPT provider then needs a new sign-in.
   */
  signOutOfChatGpt(): Promise<ChatGptSignOutResult>;
  /**
   * The address the browser ended on, pasted by the User when the sign-in
   * didn't come back to IncarnaMind: checked exactly as the browser's own
   * return, and the waiting `signInToChatGpt` finishes with it. A refused
   * address changes nothing.
   */
  pasteChatGptSignInAddress(address: string): Promise<PastedAddressResult>;
  getClaudeAccount(): Promise<ClaudeAccountStatus>;
  /**
   * Waits a few minutes at most for the browser or a pasted code. Signing in
   * doesn't choose a model: saving the "claude-account" provider does, and
   * allows its flows (ADR-0022).
   */
  signInToClaude(): Promise<ClaudeSignInResult>;
  /** Stops waiting for a browser sign-in. Nothing is kept. */
  cancelClaudeSignIn(): Promise<void>;
  /** Opens the waiting sign-in's page in the browser again; false when none is waiting. */
  reopenClaudeSignIn(): Promise<boolean>;
  /** A saved Claude account then needs a new sign-in. */
  signOutOfClaude(): Promise<ClaudeAccountStatus>;
  /** Checked exactly as the browser's own return; a refused one changes nothing. */
  pasteClaudeSignInAddress(address: string): Promise<PastedAddressResult>;
  getCopilot(): Promise<CopilotStatus>;
  /**
   * Shows GitHub's code in the status and waits until the User approves or
   * the code expires; `profile` defaults to IncarnaMind's own app. Saving the
   * "copilot" provider, not signing in, allows its flows (ADR-0022).
   */
  signInToCopilot(input?: { profile?: CopilotProfileId }): Promise<CopilotSignInResult>;
  /** Stops waiting for GitHub. Nothing is kept. */
  cancelCopilotSignIn(): Promise<void>;
  /** A saved Copilot provider then needs a new sign-in. */
  signOutOfCopilot(): Promise<CopilotStatus>;
  /**
   * Every registered external data flow, to each service it currently goes to
   * and each service the User has decided on, with that decision.
   */
  listDataFlows(): Promise<DataFlowStatus[]>;
  /** Consent requests still waiting for an answer, e.g. for a window that opened after they were raised. */
  listConsentRequests(): Promise<ConsentRequest[]>;
  respondToConsent(requestId: string, accept: boolean): Promise<void>;
  /**
   * Forgets the User's decision: the next request on the flow asks again. Returns the time it was
   * forgotten (ISO 8601), for `restoreConsent`; null when there was no decision.
   */
  revokeConsent(flowId: DataFlowId, serviceId: string): Promise<string | null>;
  /**
   * Brings back the decision `revokeConsent` forgot at `revokedAt`, as it was: no more kinds of
   * data than were accepted, the date it was made, even for a service the flow no longer goes
   * to. A decision made since stands, and so does a later forgetting: only the newest comes back.
   */
  restoreConsent(flowId: DataFlowId, serviceId: string, revokedAt: string): Promise<void>;
  /**
   * Every registered external data flow, each with the services it goes to,
   * including a flow that sends nothing now: the Privacy page lists them all.
   */
  listRegisteredDataFlows(): Promise<RegisteredDataFlow[]>;
  /**
   * The User allows a flow to one of its services from Settings, without
   * waiting to be asked, e.g. after declining it. Everything the flow sends
   * counts as accepted, and a request waiting for that flow and service is
   * answered too.
   */
  allowDataFlow(flowId: DataFlowId, serviceId: string): Promise<void>;
  /** Network traffic that carries nothing of the User's, such as update checks and model downloads. */
  listNetworkTraffic(): Promise<NetworkTraffic[]>;
  getPrivacySettings(): Promise<PrivacySettings>;
  /**
   * The folder where Microsoft's model runtime keeps usage data, when it is there and this install
   * is older than the build that stopped adding to it (#2145): its path, so Settings can say where
   * it is. Null otherwise. Only whether the folder exists is looked at, never what is in it.
   */
  getModelRuntimeFolder(): Promise<string | null>;
  /** Shows that folder in the file manager. Does nothing once it is gone. */
  showModelRuntimeFolder(): Promise<void>;
  /**
   * Changes the privacy choices on this device and returns them. Turning crash
   * reports on starts them; turning them off stops them at once. Refused if
   * this copy can't send crash reports.
   */
  updatePrivacySettings(patch: PrivacySettingsPatch): Promise<PrivacySettings>;
  /**
   * Usage data from the interface, such as a Citation opened: sent only while
   * the User agrees. Checked against src/core/usageEvents.ts either way:
   * throws InvalidInputError for an event the interface doesn't send, or a
   * field that isn't declared or doesn't fit.
   */
  recordUsage(event: UiUsageEvent): Promise<void>;
  /** Gives this install a new random ID: events from now on carry it instead of the old one. */
  resetUsageInstallId(): Promise<void>;
  /**
   * Adds what the AI wrote, or proposed and was turned down, to the record of
   * AI use (#292), one entry per input, all or none. Each Mind must exist.
   * Returns the entries. The record stays on this computer; see `AiUseEntry`.
   */
  recordAiUse(inputs: RecordAiUseInput[]): Promise<AiUseEntry[]>;
  /**
   * The record, oldest first, optionally of one Mind. Outcomes are brought up
   * to date with the Minds' content first.
   */
  listAiUse(mindId?: string): Promise<AiUseEntry[]>;
  getAiUseStatus(): Promise<AiUseStatus>;
  /** Empties the record. `restoreAiUse` takes it back. */
  clearAiUse(): Promise<AiUseCleared>;
  /** Brings back what `clearAiUse` emptied at `clearedAt`. */
  restoreAiUse(clearedAt: string): Promise<AiUseStatus>;
  /**
   * Makes the AI use statement of a Mind (#739) as a new Mind for the User to edit: in the
   * Mind's Folder, in the interface language, named after it. It states, as counts drawn from
   * what the Mind records, which models the AI wrote with and for what, how much AI text is in
   * each section and what became of it, and the results of checking Citations and sentences. A
   * figure the record doesn't hold is left out, and nothing is estimated. The Mind itself is
   * left as it is. Throws NotFoundError for an unknown Mind.
   */
  createAiUseStatement(mindId: string): Promise<Mind>;
}

export const checksCoreApiMethods: Record<keyof ChecksCoreApi, true> = {
  listChatProviders: true,
  saveChatProvider: true,
  deleteChatProvider: true,
  testChatConnection: true,
  testChatProvider: true,
  getModelRoles: true,
  getChatReadiness: true,
  listChatModels: true,
  setChatModelInMenu: true,
  listNoteModelPicks: true,
  forgetNoteModelPicks: true,
  restoreNoteModelPicks: true,
  getCostSummary: true,
  estimateRun: true,
  suggestNext: true,
  cancelSuggestion: true,
  acceptSuggestion: true,
  getSuggestionStatus: true,
  editWithAi: true,
  regenerateProposal: true,
  cancelEdit: true,
  respondToEditAsk: true,
  checkSentences: true,
  cancelCheck: true,
  checkClaim: true,
  chooseRecordCiteSource: true,
  checkItem: true,
  stopItemCheck: true,
  listItemCheckers: true,
  checkStates: true,
  readCheckDoc: true,
  fixedSince: true,
  confirmCheckQuote: true,
  pictureNotRead: true,
  editFileAsNote: true,
  planContradictionCheck: true,
  checkContradictions: true,
  planMindCheck: true,
  holdMindCheck: true,
  waitForCheckDocuments: true,
  findMindClaims: true,
  checkMind: true,
  libraryListsVersion: true,
  getFigureSchedule: true,
  getFigureScheduleChange: true,
  judgedWithNow: true,
  saveFigureScheduleExport: true,
  documentsAddedSinceChecks: true,
  takeLinked: true,
  getSecretStorage: true,
  acceptPlainTextSecretStorage: true,
  detectOllama: true,
  detectLocalServer: true,
  openOllama: true,
  selectOllama: true,
  getChatGptPlan: true,
  answerWithPlanModel: true,
  endPlanStandIn: true,
  signInToChatGpt: true,
  cancelChatGptSignIn: true,
  reopenChatGptSignIn: true,
  signOutOfChatGpt: true,
  pasteChatGptSignInAddress: true,
  getClaudeAccount: true,
  signInToClaude: true,
  cancelClaudeSignIn: true,
  reopenClaudeSignIn: true,
  signOutOfClaude: true,
  pasteClaudeSignInAddress: true,
  getCopilot: true,
  signInToCopilot: true,
  cancelCopilotSignIn: true,
  signOutOfCopilot: true,
  listDataFlows: true,
  listConsentRequests: true,
  respondToConsent: true,
  revokeConsent: true,
  restoreConsent: true,
  listRegisteredDataFlows: true,
  allowDataFlow: true,
  listNetworkTraffic: true,
  getPrivacySettings: true,
  getModelRuntimeFolder: true,
  showModelRuntimeFolder: true,
  updatePrivacySettings: true,
  recordUsage: true,
  resetUsageInstallId: true,
  recordAiUse: true,
  listAiUse: true,
  getAiUseStatus: true,
  clearAiUse: true,
  restoreAiUse: true,
  createAiUseStatement: true,
};
