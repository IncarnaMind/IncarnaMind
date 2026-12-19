import type { MockLanguageModelV4 } from "ai/test";
import type { ConversationAnswer, Core, CoreAdapters, Document, Meeting } from "../../src/core";
import { answerEnded, answerJudged, type SourceFile } from "./citations";
import { createTempDataFolder } from "./core";
import { addAndProcess, writeSourceFile } from "./documents";
import { transcribingCore, until } from "./transcription";

/**
 * A core with a local chat model (no consent needed), the files added and processed as Documents,
 * and a call going on: a question typed in the call's panel is how the built-in model is asked.
 */
export async function setUpInCall(
  model: MockLanguageModelV4,
  files: readonly SourceFile[],
  adapters: Partial<CoreAdapters> = {},
) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const { core, record, clock } = await transcribingCore(dataDir, { model, adapters });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const paths = await Promise.all(
    files.map((file) => writeSourceFile(sources, file.name, file.contents)),
  );
  const documents: Document[] = paths.length > 0 ? await addAndProcess(core, paths) : [];
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
  await until(core, meeting.id, (transcript) => transcript.state === "live");
  return { core, dataDir, documents, meeting, record, clock };
}

/** Types `text` in the call's panel; gives back where its Answer is written. */
export async function askInCall(
  core: Core,
  meeting: Meeting,
  text: string,
): Promise<{ answerId: string; conversationId: string }> {
  const result = await core.askMeetingQuestion({ meetingId: meeting.id, text });
  if (!result.asked) throw new Error(`The question wasn't asked: ${JSON.stringify(result)}`);
  return { answerId: result.answerId, conversationId: result.conversation.id };
}

/** Types `text` in the call's panel and waits for its Answer, its Citations checked. */
export async function askInCallAndFinish(
  core: Core,
  meeting: Meeting,
  text: string,
): Promise<{
  answerId: string;
  conversationId: string;
  answer: ConversationAnswer;
  finished: Extract<Awaited<ReturnType<typeof answerEnded>>, { event: "finished" }>["payload"];
}> {
  const asked = await askInCall(core, meeting, text);
  const ended = await answerEnded(core, asked.answerId);
  if (ended.event !== "finished") {
    throw new Error(`The Answer failed: ${JSON.stringify(ended.payload.error)}`);
  }
  const answer = await answerJudged(core, asked.conversationId, asked.answerId);
  return { ...asked, answer, finished: ended.payload };
}
