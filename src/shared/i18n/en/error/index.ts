import { messages as actionMessages } from "./action";
import { messages as agentMessages } from "./agent";
import { messages as annotationMessages } from "./annotation";
import { messages as answerMessages } from "./answer";
import { messages as approvalMessages } from "./approval";
import { messages as askedChangesMessages } from "./askedChanges";
import { messages as calendarMessages } from "./calendar";
import { messages as canvasMessages } from "./canvas";
import { messages as chatgptMessages } from "./chatgpt";
import { messages as checkMessages } from "./check";
import { messages as checkRecordMessages } from "./checkRecord";
import { messages as citationMessages } from "./citation";
import { messages as citationStyleMessages } from "./citationStyle";
import { messages as citeMessages } from "./cite";
import { messages as commandsMessages } from "./commands";
import { messages as comparisonMessages } from "./comparison";
import { messages as connectorMessages } from "./connector";
import { messages as consentMessages } from "./consent";
import { messages as contradictionsMessages } from "./contradictions";
import { messages as conversationMessages } from "./conversation";
import { messages as decisionMessages } from "./decision";
import { messages as deckMessages } from "./deck";
import { messages as detailsMessages } from "./details";
import { messages as dismissMessages } from "./dismiss";
import { messages as documentMessages } from "./document";
import { messages as doingMessages } from "./doing";
import { messages as editMessages } from "./edit";
import { messages as estimateMessages } from "./estimate";
import { messages as exportMessages } from "./export";
import { messages as exportMarksMessages } from "./exportMarks";
import { messages as figureMessages } from "./figure";
import { messages as filesMessages } from "./files";
import { messages as firstRunMessages } from "./firstRun";
import { messages as folderMessages } from "./folder";
import { messages as handedFileMessages } from "./handedFile";
import { messages as historyMessages } from "./history";
import { messages as importMessages } from "./import";
import { messages as layoutMessages } from "./layout";
import { messages as libraryMessages } from "./library";
import { messages as linkedFolderMessages } from "./linkedFolder";
import { messages as loadMessages } from "./load";
import { messages as localModeMessages } from "./localMode";
import { messages as meetingMessages } from "./meeting";
import { messages as meetingOfferMessages } from "./meetingOffer";
import { messages as mindMessages } from "./mind";
import { messages as mindCheckMessages } from "./mindCheck";
import { messages as mindSourceMessages } from "./mindSource";
import { messages as mindStyleMessages } from "./mindStyle";
import { messages as noteAskMessages } from "./noteAsk";
import { messages as olderKeyMessages } from "./olderKey";
import { messages as openAtLoginMessages } from "./openAtLogin";
import { messages as organizeMessages } from "./organize";
import { messages as organizeReviewMessages } from "./organizeReview";
import { messages as pasteMessages } from "./paste";
import { messages as pathMessages } from "./path";
import { messages as pdfMessages } from "./pdf";
import { messages as printMessages } from "./print";
import { messages as privacyMessages } from "./privacy";
import { messages as providerMessages } from "./provider";
import { messages as questionMessages } from "./question";
import { messages as recordCiteMessages } from "./recordCite";
import { messages as referenceMessages } from "./reference";
import { messages as researchMessages } from "./research";
import { messages as restoreMessages } from "./restore";
import { messages as searchMessages } from "./search";
import { messages as secretsMessages } from "./secrets";
import { messages as selectionMessages } from "./selection";
import { messages as signInMessages } from "./signIn";
import { messages as skillMessages } from "./skill";
import { messages as sourcesMessages } from "./sources";
import { messages as startupMessages } from "./startup";
import { messages as systemMessages } from "./system";
import { messages as tagMessages } from "./tag";
import { messages as taggingMessages } from "./tagging";
import { messages as taskMessages } from "./task";
import { messages as transcriptMessages } from "./transcript";
import { messages as transcriptionMessages } from "./transcription";
import { messages as turnPlaceMessages } from "./turnPlace";
import { messages as verifyMessages } from "./verify";
import { messages as webPageMessages } from "./webPage";

export const messages = {
  ...actionMessages,
  ...agentMessages,
  ...annotationMessages,
  ...answerMessages,
  ...approvalMessages,
  ...askedChangesMessages,
  ...calendarMessages,
  ...canvasMessages,
  ...chatgptMessages,
  ...checkMessages,
  ...checkRecordMessages,
  ...citationMessages,
  ...citationStyleMessages,
  ...citeMessages,
  ...commandsMessages,
  ...comparisonMessages,
  ...connectorMessages,
  ...consentMessages,
  ...contradictionsMessages,
  ...conversationMessages,
  ...decisionMessages,
  ...deckMessages,
  ...detailsMessages,
  ...dismissMessages,
  ...documentMessages,
  ...doingMessages,
  ...editMessages,
  ...estimateMessages,
  ...exportMessages,
  ...exportMarksMessages,
  ...figureMessages,
  ...filesMessages,
  ...firstRunMessages,
  ...folderMessages,
  ...handedFileMessages,
  ...historyMessages,
  ...importMessages,
  ...layoutMessages,
  ...libraryMessages,
  ...linkedFolderMessages,
  ...loadMessages,
  ...localModeMessages,
  ...meetingMessages,
  ...meetingOfferMessages,
  ...mindMessages,
  ...mindCheckMessages,
  ...mindSourceMessages,
  ...mindStyleMessages,
  ...noteAskMessages,
  ...olderKeyMessages,
  ...openAtLoginMessages,
  ...organizeMessages,
  ...organizeReviewMessages,
  ...pasteMessages,
  ...pathMessages,
  ...pdfMessages,
  ...printMessages,
  ...privacyMessages,
  ...providerMessages,
  ...questionMessages,
  ...recordCiteMessages,
  ...referenceMessages,
  ...researchMessages,
  ...restoreMessages,
  ...searchMessages,
  ...secretsMessages,
  ...selectionMessages,
  ...signInMessages,
  ...skillMessages,
  ...sourcesMessages,
  ...startupMessages,
  ...systemMessages,
  ...tagMessages,
  ...taggingMessages,
  ...taskMessages,
  ...transcriptMessages,
  ...transcriptionMessages,
  ...turnPlaceMessages,
  ...verifyMessages,
  ...webPageMessages,
} as const;
