import { messages as gettingStartedMessages } from "./gettingStarted";
import { messages as healthMessages } from "./health";
import { messages as homeMessages } from "./home";
import { messages as infoMessages } from "./info";
import { messages as jevMessages } from "./jev";
import { messages as libraryMessages } from "./library";
import { messages as lineMessages } from "./line";
import { messages as linkedFoldersMessages } from "./linkedFolders";
import { messages as listMessages } from "./list";
import { messages as localModeMessages } from "./localMode";
import { messages as localModelMessages } from "./localModel";
import { messages as locationMessages } from "./location";
import { messages as lookMessages } from "./look";
import { messages as meetingMessages } from "./meeting";
import { messages as meetingsMessages } from "./meetings";
import { messages as memosMessages } from "./memos";
import { messages as menuMessages } from "./menu";
import { messages as mindMessages } from "./mind";
import { messages as mindCallMessages } from "./mindCall";
import { messages as mindChangesMessages } from "./mindChanges";
import { messages as mindCheckMessages } from "./mindCheck";
import { messages as mindSourceMessages } from "./mindSource";
import { messages as mindStyleMessages } from "./mindStyle";
import { messages as missingNumberMessages } from "./missingNumber";
import { messages as modelSourceMessages } from "./modelSource";
import { messages as modelsMessages } from "./models";
import { messages as moveMessages } from "./move";
import { messages as noteMessages } from "./note";
import { messages as noteAskMessages } from "./noteAsk";
import { messages as noteColumnMessages } from "./noteColumn";
import { messages as noteDraftMessages } from "./noteDraft";
import { messages as noteTabsMessages } from "./noteTabs";
import { messages as numberingMessages } from "./numbering";
import { messages as objectMessages } from "./object";
import { messages as offersMessages } from "./offers";
import { messages as opinionsMessages } from "./opinions";
import { messages as originMessages } from "./origin";
import { messages as outputLocationMessages } from "./outputLocation";
import { messages as ownAskMessages } from "./ownAsk";
import { messages as ownAskFailedMessages } from "./ownAskFailed";
import { messages as pageMessages } from "./page";
import { messages as paletteMessages } from "./palette";
import { messages as panelMessages } from "./panel";
import { messages as peekMessages } from "./peek";
import { messages as pictureViewerMessages } from "./pictureViewer";
import { messages as plansMessages } from "./plans";
import { messages as printMessages } from "./print";
import { messages as privacyMessages } from "./privacy";
import { messages as problemReportMessages } from "./problemReport";
import { messages as proposalMessages } from "./proposal";
import { messages as providersMessages } from "./providers";

export const messages = {
  ...gettingStartedMessages,
  ...healthMessages,
  ...homeMessages,
  ...infoMessages,
  ...jevMessages,
  ...libraryMessages,
  ...lineMessages,
  ...linkedFoldersMessages,
  ...listMessages,
  ...localModeMessages,
  ...localModelMessages,
  ...locationMessages,
  ...lookMessages,
  ...meetingMessages,
  ...meetingsMessages,
  ...memosMessages,
  ...menuMessages,
  ...mindMessages,
  ...mindCallMessages,
  ...mindChangesMessages,
  ...mindCheckMessages,
  ...mindSourceMessages,
  ...mindStyleMessages,
  ...missingNumberMessages,
  ...modelSourceMessages,
  ...modelsMessages,
  ...moveMessages,
  ...noteMessages,
  ...noteAskMessages,
  ...noteColumnMessages,
  ...noteDraftMessages,
  ...noteTabsMessages,
  ...numberingMessages,
  ...objectMessages,
  ...offersMessages,
  ...opinionsMessages,
  ...originMessages,
  ...outputLocationMessages,
  ...ownAskMessages,
  ...ownAskFailedMessages,
  ...pageMessages,
  ...paletteMessages,
  ...panelMessages,
  ...peekMessages,
  ...pictureViewerMessages,
  ...plansMessages,
  ...printMessages,
  ...privacyMessages,
  ...problemReportMessages,
  ...proposalMessages,
  ...providersMessages,
} as const;
