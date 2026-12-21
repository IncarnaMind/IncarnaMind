import type { Meeting, Skill } from "../../../../core/api";
import type { Language } from "../../../../core/language";
import { translate } from "../../../../shared/i18n";
import { core } from "../../core";
import type { SlashItem } from "../../editor/slashItems";
import { useT } from "../../i18n";
import { setPendingTemplate, setTemplateProblem } from "../../meetingNotesAsked";
import { skillsInListOrder, skillTitle } from "../../skillText";
import { useAppStore } from "../../store";
import { meetingWriteNotesRequest, writeMeetingNotes } from "../../writeMeetingNotes";
import { CheckLineIcon } from "../icons";
import { menuItemClass, menuRuleClass } from "../ui";

export const meetingWriteupSkills = (skills: readonly Skill[]) =>
  skillsInListOrder(skills.filter((skill) => skill.enabled && skill.meetingTemplate));

export function canChooseMeetingTemplate(meeting: Meeting): boolean {
  return (
    meeting.kind === "meeting" &&
    (meeting.status !== "stopped" ||
      (meeting.transcript?.state === "saved" &&
        meeting.fill?.state !== "waiting" &&
        meeting.fill?.state !== "filling"))
  );
}

export async function applyMeetingWriteupTemplate(
  meetingId: string,
  templateId: string | null,
): Promise<boolean> {
  setTemplateProblem(meetingId, null);
  setPendingTemplate(meetingId, undefined);
  try {
    const updated = await core.setMeetingWriteupTemplate(meetingId, templateId);
    if (
      updated.kind === "meeting" &&
      updated.status === "stopped" &&
      updated.transcript?.state === "saved"
    ) {
      if (updated.fill?.state === "own-ai") {
        const { skills, settings } = useAppStore.getState();
        const language = settings?.language ?? "en";
        const words = meetingWriteNotesRequest(
          updated,
          skills,
          (key, params) => translate(language, key, params),
          templateId,
        );
        const agentId = updated.fill.agentId ?? null;
        void writeMeetingNotes(updated, words, agentId, { templateId })
          .then((went) => {
            if (!went && agentId) {
              setTemplateProblem(meetingId, { kind: "agent-unavailable", agentId });
            }
          })
          .catch(useAppStore.getState().reportError);
      } else if (updated.fill?.state === "off" && updated.fill.problem) {
        setPendingTemplate(meetingId, templateId);
        setTemplateProblem(meetingId, { kind: "fill-problem", problem: updated.fill.problem });
      }
    }
    return true;
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  }
}

export function meetingTemplateSlashItems(
  meeting: Meeting | undefined,
  skills: readonly Skill[],
  language: Language,
): SlashItem[] {
  if (meeting?.status !== "stopped" || !canChooseMeetingTemplate(meeting)) return [];
  return meetingWriteupSkills(skills).map((skill) => ({
    id: `meeting-template-${skill.name}`,
    label: { text: skillTitle(skill.name, (key, params) => translate(language, key, params)) },
    section: "skills.settings.meetings",
    keywords: ["meeting", "template", "会议", "模板"],
    icon: "≡",
    run(editor, range) {
      editor.chain().focus().deleteRange(range).run();
      void applyMeetingWriteupTemplate(meeting.id, skill.id);
    },
  }));
}

export function MeetingTemplateRows({
  meeting,
  onChoose,
}: {
  meeting: Meeting;
  onChoose(templateId: string | null): void;
}) {
  const t = useT();
  const choices = meetingWriteupSkills(useAppStore((state) => state.skills));
  const chosen = choices.find((skill) => skill.id === meeting.writeupTemplateId);
  const rows = [
    { id: null, title: t("meetings.template.none") },
    ...choices.map((skill) => ({
      id: skill.id,
      title: skillTitle(skill.name, t),
      name: skill.name,
    })),
  ];
  return (
    <>
      {rows.map((row) => {
        const selected = row.id === (chosen?.id ?? null);
        return (
          <button
            key={row.id ?? "default"}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            data-testid={`meeting-writeup-${"name" in row ? row.name : "default"}`}
            className={`${menuItemClass} pl-2`}
            onClick={() => onChoose(row.id)}
          >
            <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
              {selected && <CheckLineIcon />}
            </span>
            <span className="min-w-0 truncate">{row.title}</span>
          </button>
        );
      })}
      {meeting.status === "stopped" && (
        <>
          <hr className={menuRuleClass} />
          <button
            type="button"
            role="menuitem"
            data-testid="meeting-writeup-again"
            className={`${menuItemClass} pl-7`}
            onClick={() => onChoose(chosen?.id ?? null)}
          >
            {t("meetings.template.fillAgain")}
          </button>
        </>
      )}
    </>
  );
}
