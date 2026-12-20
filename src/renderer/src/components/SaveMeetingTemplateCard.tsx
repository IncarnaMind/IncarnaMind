import { useEffect, useRef } from "react";
import { core } from "../core";
import { useT } from "../i18n";
import { closeSaveTemplate, templateSaved, useSaveMeetingTemplate } from "../saveMeetingTemplate";
import { skillTitle } from "../skills";
import { useAppStore } from "../store";
import { MeetingTemplateEditor } from "./MeetingTemplateEditor";
import { ProblemLine } from "./ProblemLine";

/**
 * Save as a meeting template, in the Note it is made from: at the foot of its
 * text, the draft to edit in place and save, then a line saying it is saved.
 * The Note stays as it is: this is a card in it, not a dialog over it.
 */
export function SaveMeetingTemplateCard({ mindId }: { mindId: string }) {
  const t = useT();
  const state = useSaveMeetingTemplate((store) => store.byMind[mindId]);
  const openSettings = useAppStore((store) => store.openSettings);
  const region = useRef<HTMLElement>(null);

  const phase = state?.phase;
  useEffect(() => {
    if (phase) region.current?.scrollIntoView({ block: "nearest" });
  }, [phase]);

  if (!state || state.phase === "opening-template") return null;
  const close = () => closeSaveTemplate(mindId);
  return (
    <section
      ref={region}
      aria-label={t("meetings.template.saveAs")}
      data-testid="make-skill"
      data-phase={state.phase}
      className="mt-6 mb-4"
    >
      {state.phase === "editing" && (
        <MeetingTemplateEditor
          testId="make-skill-editor"
          initial={state.draft}
          title={t("meetings.template.saveAs")}
          note={t(
            state.draft.steps
              ? "meetings.template.reviewHeadings"
              : "meetings.template.addHeadings",
          )}
          save={(draft) => core.createSkill({ ...draft, meetingTemplate: true })}
          onSaved={(skill) => templateSaved(mindId, skill.name)}
          onCancel={close}
        />
      )}
      {state.phase === "saved" && (
        <ProblemLine
          role="status"
          testId="make-skill-saved"
          action={{
            label: t("meetings.settings.templates"),
            testId: "make-skill-open-settings",
            onClick: () => openSettings("meetings", "meeting-templates"),
          }}
          also={{ label: t("skills.edit.close"), testId: "make-skill-close", onClick: close }}
        >
          {t("skills.edit.saved", { name: skillTitle(state.name, t) })}
        </ProblemLine>
      )}
    </section>
  );
}
