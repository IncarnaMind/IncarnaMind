import type { Meeting, Skill } from "../api";
import type { Language } from "../language";
import { callLanguage } from "../meetings/fillPrompt";
import { type WriteupPlan, type WriteupTemplate, writeupPlan } from "../meetings/writeupTemplates";
import type { NoteRequestPurpose } from "./noteAskPurpose";
import type { OwnAiLiveMeeting } from "./noteRequestPrompt";

const CALL_LANGUAGES = { English: "en", Chinese: "zh-CN" } as const;

export interface MeetingNotesTemplateHost {
  listMeetings(): readonly Meeting[];
  isLive(meeting: Meeting): boolean;
  documentName(documentId: string): string | null;
  /** Whether the Transcript has lines and none of them is the User's. */
  hasNoMe(meetingId: string, documentId: string): boolean;
  listSkills(): readonly Skill[];
  skillDraft(skillId: string): Promise<{ steps: string }>;
  passagesOf(documentId: string): Promise<readonly { text: string }[]>;
  language(): Language;
}

export function createMeetingNotesContext(host: MeetingNotesTemplateHost) {
  async function writeupTemplate(skillId: string): Promise<WriteupTemplate | null> {
    const skill = host
      .listSkills()
      .find((each) => each.id === skillId && each.meetingTemplate && each.enabled);
    if (!skill) return null;
    const { steps } = await host.skillDraft(skill.id);
    return { steps, fillUncovered: skill.meetingFillUncovered !== false };
  }

  function liveMeeting(mindId: string, includeStopped = false): OwnAiLiveMeeting | null {
    const meeting = host
      .listMeetings()
      .find(
        (each) =>
          each.mindId === mindId &&
          ((includeStopped && each.status === "stopped") ||
            (each.kind === "meeting" && host.isLive(each))),
      );
    if (!meeting) return null;
    const documentId = meeting.transcript?.documentId ?? null;
    if (meeting.status === "stopped" && !documentId) return null;
    return {
      transcript: documentId ? host.documentName(documentId) : null,
      ...(documentId && { documentId }),
      ...(meeting.status === "stopped" && { stopped: true }),
      ...(meeting.status === "stopped" &&
        documentId &&
        host.hasNoMe(meeting.id, documentId) && { noMe: true as const }),
      ...(meeting.kind === "memo" && { kind: "memo" as const }),
      unconfirmed: meeting.status === "stopped" ? [] : (meeting.transcript?.partials ?? []),
    };
  }

  async function meetingTemplate(
    mindId: string,
    purpose: NoteRequestPurpose,
  ): Promise<WriteupPlan | null> {
    if (purpose.kind !== "meeting-notes") return null;
    const meeting = host
      .listMeetings()
      .find(
        (each) => each.mindId === mindId && each.kind === "meeting" && each.status === "stopped",
      );
    if (!meeting) return null;
    const templateId =
      purpose.templateId !== undefined ? purpose.templateId : (meeting.writeupTemplateId ?? null);
    if (!templateId) return null;
    const selected = await writeupTemplate(templateId);
    if (!selected) return null;
    const documentId = meeting.transcript?.documentId ?? null;
    const passages = documentId ? await host.passagesOf(documentId) : [];
    const spoken = callLanguage(passages);
    const language = spoken ? CALL_LANGUAGES[spoken] : host.language();
    return writeupPlan(selected, language);
  }

  return { writeupTemplate, liveMeeting, meetingTemplate };
}
