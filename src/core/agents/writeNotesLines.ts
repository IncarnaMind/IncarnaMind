import { USER_TOKEN } from "../meetings/userName";
import { ownAiWriteupInstructions } from "../meetings/writeupTemplates";
import type { OwnAiLiveMeeting } from "./noteRequestPrompt";
import { TRANSCRIPT_DATA_TAG, taggedData } from "./preloadedRequest";

/**
 * What a request from a stopped meeting's or voice memo's Note tells the agent about writing notes
 * from its Transcript, on either path (#3156, #4392): `lead` says where the Transcript is, and
 * `handlesFrom`, where the agent's path cites with sentence handles, where they come from.
 */
export function writeNotesLines(
  meeting: OwnAiLiveMeeting & { documentId: string },
  lead: string,
  handlesFrom: string | null,
  hasUserName = false,
): string[] {
  const transcript =
    meeting.transcript === null
      ? `Its Transcript (documentId: ${meeting.documentId})`
      : `Its Transcript is “${meeting.transcript}” (documentId: ${meeting.documentId})`;
  const block =
    meeting.preloadedTranscript !== undefined
      ? taggedData(TRANSCRIPT_DATA_TAG, meeting.preloadedTranscript)
      : [];
  if (meeting.kind === "memo") {
    return [
      `This note is for a voice memo. ${transcript}. ${lead}`,
      "Write the notes in the User's own words, keeping their voice, meaning, figures, dates, and qualifiers while cleaning up filler and repetition — never invent facts not spoken.",
      ...(handlesFrom === null
        ? []
        : [
            `Cite every sentence and bullet with the [:…] sentence handles from ${handlesFrom} (or existing [cite:…] tokens) for every transcript line it draws on.`,
          ]),
      ...block,
    ];
  }
  return [
    `This note is for a recorded meeting. ${transcript}. ${lead}`,
    hasUserName
      ? `When writing notes from the Transcript: “Me” is the User — write them as ${USER_TOKEN} in every language (“my” as ${USER_TOKEN}'s or ${USER_TOKEN}的), keeping “we” or “our” (我们) where they spoke for their side, never as “I”, “Me”, “我” or “the User”. “Them” is the other side, and numbered speakers (Speaker 2, 发言人 2) are unnamed — never invent a name, currency or unit not spoken.`
      : "When writing notes from the Transcript: “Me” is the User, who reads these notes: write them in the first person (I, my; 我), and as we or our (我们) where they speak for their side, never as “Me” or “the User”. “Them” is the other side, and numbered speakers (Speaker 2, 发言人 2) are unnamed — never invent a name, currency or unit not spoken.",
    "State only what the Transcript says: keep offers, suggestions, plans, wishes and conditions (“can do”, “will”, “would like”, “if …”) as such instead of writing them as settled decisions or completed facts, and never add “no deadline” or “unanswered” unless a line says so.",
    handlesFrom === null
      ? "Write every sentence and bullet only from the Transcript lines it draws on: every figure, date, owner, speaker, condition and agreement the sentence states must appear in those lines together. For a decision or agreement, draw on both what was agreed and, when on another line, the line that agrees to it — never a bare agreement alone. In a summary or overview sentence, name only topics and outcomes shown in the lines it draws on."
      : `Cite every sentence and bullet with the [:…] sentence handles from ${handlesFrom} (or existing [cite:…] tokens) for every transcript line it draws on: every figure, date, owner, speaker, condition and agreement the sentence states must appear in its cited lines together. For a decision or agreement, cite both what was agreed and, when on another line, the line that agrees to it — never a bare agreement alone. In a summary or overview sentence, name only topics and outcomes shown in its cited lines.`,
    "If the Note already has content, call read_mind (named: true) first. Keep every block, heading, and line marked as the User's or as another request's intact (you may add supported details under them); replace the earlier meeting notes, the blocks with no such mark, with the newly organized notes in one propose_changes call so one Undo restores the earlier notes.",
    ...(meeting.template ? ownAiWriteupInstructions(meeting.template, handlesFrom !== null) : []),
    ...block,
  ];
}
