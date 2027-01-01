import { messages as activityMessages } from "./activity";
import { messages as analysisMessages } from "./analysis";
import { messages as answerMessages } from "./answer";
import { messages as askMessages } from "./ask";
import { messages as askedMessages } from "./asked";
import { messages as bundleMessages } from "./bundle";
import { messages as canvasMessages } from "./canvas";
import { messages as chartMessages } from "./chart";
import { messages as checkMessages } from "./check";
import { messages as citationMessages } from "./citation";
import { messages as citeMessages } from "./cite";
import { messages as clientMessages } from "./client";
import { messages as connectMessages } from "./connect";
import { messages as connectAllMessages } from "./connectAll";
import { messages as createMessages } from "./create";
import { messages as deckMessages } from "./deck";
import { messages as doneMessages } from "./done";
import { messages as figureAsksMessages } from "./figureAsks";
import { messages as findMessages } from "./find";
import { messages as foldersMessages } from "./folders";
import { messages as handOverMessages } from "./handOver";
import { messages as installMessages } from "./install";
import { messages as kindMessages } from "./kind";
import { messages as listMessages } from "./list";
import { messages as mindMessages } from "./mind";
import { messages as noteMessages } from "./note";
import { messages as notSharedMessages } from "./notShared";
import { messages as ownCheckMessages } from "./ownCheck";
import { messages as pairingMessages } from "./pairing";
import { messages as pictureMessages } from "./picture";
import { messages as problemMessages } from "./problem";
import { messages as programsMessages } from "./programs";
import { messages as proposeMessages } from "./propose";
import { messages as readMessages } from "./read";
import { messages as reasonMessages } from "./reason";
import { messages as requestMessages } from "./request";
import { messages as resultMessages } from "./result";
import { messages as scaleSlipMessages } from "./scaleSlip";
import { messages as searchMessages } from "./search";
import { messages as sentenceMessages } from "./sentence";
import { messages as settingsMessages } from "./settings";
import { messages as setupMessages } from "./setup";
import { messages as shareMessages } from "./share";
import { messages as unreadMessages } from "./unread";
import { messages as writeMessages } from "./write";
import { messages as writtenMessages } from "./written";

export const messages = {
  ...activityMessages,
  ...analysisMessages,
  ...answerMessages,
  ...askMessages,
  ...askedMessages,
  ...bundleMessages,
  ...canvasMessages,
  ...chartMessages,
  ...checkMessages,
  ...citationMessages,
  ...citeMessages,
  ...clientMessages,
  ...connectMessages,
  ...connectAllMessages,
  ...createMessages,
  ...deckMessages,
  ...doneMessages,
  ...findMessages,
  ...foldersMessages,
  ...handOverMessages,
  ...installMessages,
  ...kindMessages,
  ...listMessages,
  ...mindMessages,
  ...notSharedMessages,
  ...noteMessages,
  ...ownCheckMessages,
  ...pairingMessages,
  ...pictureMessages,
  ...problemMessages,
  ...programsMessages,
  ...proposeMessages,
  ...readMessages,
  ...reasonMessages,
  ...requestMessages,
  ...resultMessages,
  ...figureAsksMessages,
  ...scaleSlipMessages,
  ...searchMessages,
  ...sentenceMessages,
  ...settingsMessages,
  ...setupMessages,
  ...shareMessages,
  ...unreadMessages,
  ...writeMessages,
  ...writtenMessages,
} as const;
