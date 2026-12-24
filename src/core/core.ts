import type { CoreAdapters } from "./adapters";
import { apiAccounts } from "./core/apiAccounts";
import { apiCalendars } from "./core/apiCalendars";
import { apiChecks } from "./core/apiChecks";
import { apiCitations } from "./core/apiCitations";
import { apiConversations } from "./core/apiConversations";
import { apiDecksCanvases } from "./core/apiDecksCanvases";
import { apiDocuments } from "./core/apiDocuments";
import { apiExports } from "./core/apiExports";
import { apiFilesAgents } from "./core/apiFilesAgents";
import { apiHandedFiles } from "./core/apiHandedFiles";
import { apiLibrary } from "./core/apiLibrary";
import { apiLifecycle } from "./core/apiLifecycle";
import { apiLinkedFolders } from "./core/apiLinkedFolders";
import { apiMeetings } from "./core/apiMeetings";
import { apiMindStyle } from "./core/apiMindStyle";
import { apiMinds } from "./core/apiMinds";
import { apiNewVersions } from "./core/apiNewVersions";
import { apiOwnAi } from "./core/apiOwnAi";
import { apiProviders } from "./core/apiProviders";
import { apiSettingsPrivacy } from "./core/apiSettingsPrivacy";
import { createCoreLate, type Stage0 } from "./core/late";
import { setupAgentPrep } from "./core/setupAgentPrep";
import { setupAgents } from "./core/setupAgents";
import { setupAnswers } from "./core/setupAnswers";
import { setupCheckHelpers } from "./core/setupCheckHelpers";
import { setupChecks } from "./core/setupChecks";
import { setupContent } from "./core/setupContent";
import { setupDecisions } from "./core/setupDecisions";
import { setupDeckProposals } from "./core/setupDeckProposals";
import { setupDocuments } from "./core/setupDocuments";
import { setupEdits } from "./core/setupEdits";
import { setupExports } from "./core/setupExports";
import { setupFinalWiring } from "./core/setupFinalWiring";
import { setupHandedOnDisk } from "./core/setupHandedOnDisk";
import { setupHandOver } from "./core/setupHandOver";
import { setupLibrary } from "./core/setupLibrary";
import { setupMeetingAsk } from "./core/setupMeetingAsk";
import { setupMeetingBriefs } from "./core/setupMeetingBriefs";
import { setupMeetingFill } from "./core/setupMeetingFill";
import { setupMeetingHelp } from "./core/setupMeetingHelp";
import { setupMeetingOffers } from "./core/setupMeetingOffers";
import { setupMeetingSummaries } from "./core/setupMeetingSummaries";
import { setupMeetings } from "./core/setupMeetings";
import { setupMindActions } from "./core/setupMindActions";
import { setupModels } from "./core/setupModels";
import { setupOutputFiles } from "./core/setupOutputFiles";
import { setupOwnAiChecks } from "./core/setupOwnAiChecks";
import { setupOwnAiConversations } from "./core/setupOwnAiConversations";
import { setupPrivacyTraffic } from "./core/setupPrivacyTraffic";
import { setupProviders } from "./core/setupProviders";
import { setupReadiness } from "./core/setupReadiness";
import { setupReferences } from "./core/setupReferences";
import { setupScope } from "./core/setupScope";
import { setupSources } from "./core/setupSources";
import { setupStartup } from "./core/setupStartup";
import { openStorage, setupStorage } from "./core/setupStorage";
import { setupTranscriptionModels } from "./core/setupTranscriptionModels";
import { setupTranscripts } from "./core/setupTranscripts";
import type { Core } from "./core/types";
import type { Database } from "./storage";

export { type Core, DATABASE_FILE } from "./core/types";

export function createCore(adapters: CoreAdapters): Core {
  const db = openStorage(adapters);
  try {
    return assembleCore(adapters, db);
  } catch (error) {
    // Windows doesn't let the User move a damaged database aside while it is open.
    db.close();
    throw error;
  }
}

function assembleCore(adapters: CoreAdapters, db: Database): Core {
  const { late, bind } = createCoreLate();
  const s0: Stage0 & { db: Database } = { adapters, late, bind, db };
  const s1 = { ...s0, ...setupStorage(s0) };
  const s2 = { ...s1, ...setupContent(s1) };
  const s3 = { ...s2, ...setupModels(s2) };
  const s4 = { ...s3, ...setupDocuments(s3) };
  const s5 = { ...s4, ...setupProviders(s4) };
  const s6 = { ...s5, ...setupSources(s5) };
  const s7 = { ...s6, ...setupScope(s6) };
  const s8 = { ...s7, ...setupAnswers(s7) };
  const s9 = { ...s8, ...setupMindActions(s8) };
  const s10 = { ...s9, ...setupEdits(s9) };
  const s11 = { ...s10, ...setupChecks(s10) };
  const s12 = { ...s11, ...setupCheckHelpers(s11) };
  const s13 = { ...s12, ...setupExports(s12) };
  const s14 = { ...s13, ...setupOutputFiles(s13) };
  const s15 = { ...s14, ...setupDecisions(s14) };
  const s16 = { ...s15, ...setupLibrary(s15) };
  const s17 = { ...s16, ...setupReferences(s16) };
  const s18 = { ...s17, ...setupReadiness(s17) };
  const s19 = { ...s18, ...setupPrivacyTraffic(s18) };
  const s20 = { ...s19, ...setupStartup(s19) };
  const s21 = { ...s20, ...setupTranscriptionModels(s20) };
  const s22 = { ...s21, ...setupTranscripts(s21) };
  const s23 = { ...s22, ...setupMeetings(s22) };
  const s24 = { ...s23, ...setupMeetingHelp(s23) };
  const s25 = { ...s24, ...setupMeetingAsk(s24) };
  const s26 = { ...s25, ...setupMeetingFill(s25) };
  const s27 = { ...s26, ...setupMeetingOffers(s26) };
  const s28 = { ...s27, ...setupHandOver(s27) };
  const s29 = { ...s28, ...setupDeckProposals(s28) };
  const s30 = { ...s29, ...setupAgentPrep(s29) };
  const s31 = { ...s30, ...setupAgents(s30) };
  const s31b = { ...s31, ...setupHandedOnDisk(s31) };
  const s32 = { ...s31b, ...setupMeetingSummaries(s31b) };
  const s33 = { ...s32, ...setupMeetingBriefs(s32) };
  const s34 = { ...s33, ...setupOwnAiChecks(s33) };
  const s35 = { ...s34, ...setupOwnAiConversations(s34) };
  const s36 = { ...s35, ...setupFinalWiring(s35) };
  const ctx = s36;
  const api: Core = {
    ...apiMinds(ctx),
    ...apiConversations(ctx),
    ...apiSettingsPrivacy(ctx),
    ...apiDocuments(ctx),
    ...apiNewVersions(ctx),
    ...apiLinkedFolders(ctx),
    ...apiLibrary(ctx),
    ...apiCitations(ctx),
    ...apiProviders(ctx),
    ...apiAccounts(ctx),
    ...apiChecks(ctx),
    ...apiExports(ctx),
    ...apiMindStyle(ctx),
    ...apiCalendars(ctx),
    ...apiMeetings(ctx),
    ...apiFilesAgents(ctx),
    ...apiHandedFiles(ctx),
    ...apiOwnAi(ctx),
    ...apiDecksCanvases(ctx),
    ...apiLifecycle(ctx),
  };
  bind({ api });
  return api;
}
