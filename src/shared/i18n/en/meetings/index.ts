import { messages as audioMessages } from "./audio";
import { messages as barMessages } from "./bar";
import { messages as briefMessages } from "./brief";
import { messages as callHelpMessages } from "./callHelp";
import { messages as cantRecordMessages } from "./cantRecord";
import { messages as commandMessages } from "./command";
import { messages as durationMessages } from "./duration";
import { messages as fieldMessages } from "./field";
import { messages as fillMessages } from "./fill";
import { messages as footMessages } from "./foot";
import { messages as guideMessages } from "./guide";
import { messages as healthMessages } from "./health";
import { messages as helpMessages } from "./help";
import { messages as hintMessages } from "./hint";
import { messages as joinedMessages } from "./joined";
import { messages as keyMessages } from "./key";
import { messages as leftApartMessages } from "./leftApart";
import { messages as levelMessages } from "./level";
import { messages as lineMessages } from "./line";
import { messages as markMessages } from "./mark";
import { messages as memoMessages } from "./memo";
import { messages as micMessages } from "./mic";
import { messages as mindTitleMessages } from "./mindTitle";
import { messages as mineMessages } from "./mine";
import { messages as modelMessages } from "./model";
import { messages as notesAgentMessages } from "./notesAgent";
import { messages as noticeMessages } from "./notice";
import { messages as panelMessages } from "./panel";
import { messages as questionMessages } from "./question";
import { messages as quickNoteMessages } from "./quickNote";
import { messages as recordMessages } from "./record";
import { messages as recordingMessages } from "./recording";
import { messages as reviewMessages } from "./review";
import { messages as routeMessages } from "./route";
import { messages as screenMessages } from "./screen";
import { messages as scriptMessages } from "./script";
import { messages as settingsMessages } from "./settings";
import { messages as setUpMessages } from "./setUp";
import { messages as startMessages } from "./start";
import { messages as summaryMessages } from "./summary";
import { messages as templateMessages } from "./template";
import { messages as transcriptMessages } from "./transcript";
import { messages as viewsMessages } from "./views";
import { messages as wordsMessages } from "./words";

export const messages = {
  ...audioMessages,
  ...barMessages,
  ...briefMessages,
  ...callHelpMessages,
  ...cantRecordMessages,
  ...commandMessages,
  ...durationMessages,
  ...fieldMessages,
  ...fillMessages,
  ...footMessages,
  ...guideMessages,
  ...healthMessages,
  ...helpMessages,
  ...hintMessages,
  ...joinedMessages,
  ...keyMessages,
  ...leftApartMessages,
  ...levelMessages,
  ...lineMessages,
  ...markMessages,
  ...memoMessages,
  ...micMessages,
  ...mindTitleMessages,
  ...mineMessages,
  ...modelMessages,
  ...notesAgentMessages,
  ...noticeMessages,
  ...panelMessages,
  ...questionMessages,
  ...quickNoteMessages,
  ...recordMessages,
  ...recordingMessages,
  ...reviewMessages,
  ...routeMessages,
  ...screenMessages,
  ...scriptMessages,
  ...setUpMessages,
  ...settingsMessages,
  ...startMessages,
  ...summaryMessages,
  ...templateMessages,
  ...transcriptMessages,
  ...viewsMessages,
  ...wordsMessages,
} as const;
