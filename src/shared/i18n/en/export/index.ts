import { messages as actionMessages } from "./action";
import { messages as allowMessages } from "./allow";
import { messages as asMessages } from "./as";
import { messages as cancelMessages } from "./cancel";
import { messages as changeMessages } from "./change";
import { messages as changedMessages } from "./changed";
import { messages as changeFolderMessages } from "./changeFolder";
import { messages as changeLocationMessages } from "./changeLocation";
import { messages as chartMessages } from "./chart";
import { messages as checkCommentsMessages } from "./checkComments";
import { messages as checkedByMessages } from "./checkedBy";
import { messages as checkFirstMessages } from "./checkFirst";
import { messages as checkFirstActionMessages } from "./checkFirstAction";
import { messages as citationMessages } from "./citation";
import { messages as citationPlaceMessages } from "./citationPlace";
import { messages as citationStyleMessages } from "./citationStyle";
import { messages as citedCitationsMessages } from "./citedCitations";
import { messages as citedDocumentsMessages } from "./citedDocuments";
import { messages as cleanMessages } from "./clean";
import { messages as commentMessages } from "./comment";
import { messages as commentFailedChecksMessages } from "./commentFailedChecks";
import { messages as contentsMessages } from "./contents";
import { messages as csvMessages } from "./csv";
import { messages as dataFolderMessages } from "./dataFolder";
import { messages as dismissMessages } from "./dismiss";
import { messages as doneInMessages } from "./doneIn";
import { messages as excelMessages } from "./excel";
import { messages as failedMessages } from "./failed";
import { messages as figureMessages } from "./figure";
import { messages as fileCommentsMessages } from "./fileComments";
import { messages as formatMessages } from "./format";
import { messages as hiddenColumnsMessages } from "./hiddenColumns";
import { messages as htmlMessages } from "./html";
import { messages as includeMyCommentsMessages } from "./includeMyComments";
import { messages as includeQuestionsMessages } from "./includeQuestions";
import { messages as keywordsMessages } from "./keywords";
import { messages as leftFiguresMessages } from "./leftFigures";
import { messages as markAiTextMessages } from "./markAiText";
import { messages as menuMessages } from "./menu";
import { messages as moreMessages } from "./more";
import { messages as myCommentsMessages } from "./myComments";
import { messages as needsDetailsMessages } from "./needsDetails";
import { messages as notesMessages } from "./notes";
import { messages as notLaidOutMessages } from "./notLaidOut";
import { messages as openMessages } from "./open";
import { messages as optionsMessages } from "./options";
import { messages as packMessages } from "./pack";
import { messages as pageNumbersMessages } from "./pageNumbers";
import { messages as partsMessages } from "./parts";
import { messages as questionMessages } from "./question";
import { messages as questionsLeftOutMessages } from "./questionsLeftOut";
import { messages as recordMessages } from "./record";
import { messages as rewrittenMessages } from "./rewritten";
import { messages as runningMessages } from "./running";
import { messages as savedMessages } from "./saved";
import { messages as saveToMessages } from "./saveTo";
import { messages as savingMessages } from "./saving";
import { messages as sentNotKeptMessages } from "./sentNotKept";
import { messages as shareMessages } from "./share";
import { messages as showMessages } from "./show";
import { messages as tableMessages } from "./table";
import { messages as tellsMessages } from "./tells";
import { messages as theirChangesMessages } from "./theirChanges";
import { messages as trackChangesMessages } from "./trackChanges";
import { messages as trackedMessages } from "./tracked";
import { messages as tryAgainMessages } from "./tryAgain";
import { messages as unmarkedMessages } from "./unmarked";
import { messages as unnamedDocumentMessages } from "./unnamedDocument";
import { messages as unnamedSourcesMessages } from "./unnamedSources";
import { messages as unverifiedMessages } from "./unverified";
import { messages as watermarkMessages } from "./watermark";
import { messages as wordMessages } from "./word";

export const messages = {
  ...actionMessages,
  ...allowMessages,
  ...asMessages,
  ...cancelMessages,
  ...changeMessages,
  ...changeFolderMessages,
  ...changeLocationMessages,
  ...changedMessages,
  ...chartMessages,
  ...checkCommentsMessages,
  ...checkFirstMessages,
  ...checkFirstActionMessages,
  ...checkedByMessages,
  ...citationMessages,
  ...citationPlaceMessages,
  ...citationStyleMessages,
  ...citedCitationsMessages,
  ...citedDocumentsMessages,
  ...cleanMessages,
  ...commentMessages,
  ...commentFailedChecksMessages,
  ...contentsMessages,
  ...csvMessages,
  ...dataFolderMessages,
  ...dismissMessages,
  ...doneInMessages,
  ...excelMessages,
  ...failedMessages,
  ...figureMessages,
  ...fileCommentsMessages,
  ...formatMessages,
  ...hiddenColumnsMessages,
  ...htmlMessages,
  ...includeMyCommentsMessages,
  ...includeQuestionsMessages,
  ...keywordsMessages,
  ...leftFiguresMessages,
  ...markAiTextMessages,
  ...menuMessages,
  ...moreMessages,
  ...myCommentsMessages,
  ...needsDetailsMessages,
  ...notesMessages,
  ...notLaidOutMessages,
  ...openMessages,
  ...optionsMessages,
  ...packMessages,
  ...pageNumbersMessages,
  ...partsMessages,
  ...questionMessages,
  ...questionsLeftOutMessages,
  ...recordMessages,
  ...rewrittenMessages,
  ...runningMessages,
  ...saveToMessages,
  ...savedMessages,
  ...savingMessages,
  ...sentNotKeptMessages,
  ...shareMessages,
  ...showMessages,
  ...tableMessages,
  ...tellsMessages,
  ...theirChangesMessages,
  ...trackChangesMessages,
  ...trackedMessages,
  ...tryAgainMessages,
  ...unmarkedMessages,
  ...unnamedDocumentMessages,
  ...unnamedSourcesMessages,
  ...unverifiedMessages,
  ...watermarkMessages,
  ...wordMessages,
} as const;
