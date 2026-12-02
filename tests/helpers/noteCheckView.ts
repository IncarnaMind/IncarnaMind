import type { Core } from "../../src/core";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { cardStageOf, wholeCheckStands } from "../../src/renderer/src/editor/checkCardStage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { readNoteState } from "../../src/renderer/src/noteState";
import { translate } from "../../src/shared/i18n";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { connectToMind } from "./mindClient";
import { readMind } from "./minds";

/**
 * A Note's check marks, its check record, whether the whole check stands, and its Check button and
 * card as the UI shows them with no run going.
 */
export async function noteCheckView(core: Core, mindId: string, language: "en" | "zh-CN" = "en") {
  const mind = (await core.listMinds()).find((each) => each.id === mindId);
  const folderId = mind?.folderId ?? null;
  const noteClient = await connectToMind(core, mindId);
  await noteClient.settled();
  const marks = claimSpans(readMind(noteClient), null);
  const run = mindCheckOf(noteClient.doc);
  const { health, state } = readNoteState({
    doc: noteClient.doc,
    cellFigures: [],
    footing: [],
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId,
  });
  const wholeCheck = wholeCheckStands(run, health);
  const button = checkButtonOf(
    { state, running: null, asked: null, waiting: false, justChecked: false, wholeCheck },
    (key, params) => translate(language, key, params),
    language,
  );
  const card = cardStageOf({ progress: null, state, wholeCheck, health, problem: false });
  return { client: noteClient, folderId, marks, run, health, state, wholeCheck, button, card };
}
