/**
 * Save as a meeting template, the window's side: reading the headings from a
 * stopped meeting's Note and holding what the Note's card shows (see
 * `SaveMeetingTemplateCard`): the draft to edit, or the template saved.
 * Each Note has its own, so another Note or a tab change leaves it as it is.
 */
import { create } from "zustand";
import type { SkillDraft } from "../../core/api";
import { noteOf } from "./editor/meetingNotes";
import { translateNow } from "./i18n";
import { showNotesOf } from "./meetingViews";
import { useAppStore } from "./store";

export type SaveTemplateState =
  | { phase: "opening-template" }
  | { phase: "editing"; draft: SkillDraft }
  | { phase: "saved"; name: string };

interface SaveTemplateStore {
  /** By Mind. */
  byMind: Readonly<Record<string, SaveTemplateState>>;
}

export const useSaveMeetingTemplate = create<SaveTemplateStore>()(() => ({ byMind: {} }));

export function canStartTemplateDraft(mindId: string) {
  const phase = useSaveMeetingTemplate.getState().byMind[mindId]?.phase;
  return phase !== "opening-template" && phase !== "editing";
}

const set = (mindId: string, state: SaveTemplateState | null) =>
  useSaveMeetingTemplate.setState((store) => {
    const next = { ...store.byMind };
    if (state === null) delete next[mindId];
    else next[mindId] = state;
    return { byMind: next };
  });

export async function startTemplateFromMeeting(mindId: string): Promise<void> {
  if (!canStartTemplateDraft(mindId)) return;
  const previous = useSaveMeetingTemplate.getState().byMind[mindId];
  const opening = { phase: "opening-template" } as const;
  set(mindId, opening);
  try {
    const draft = await templateDraftFromHeadings(mindId);
    if (useSaveMeetingTemplate.getState().byMind[mindId] === opening) {
      set(mindId, { phase: "editing", draft });
    }
  } catch (error) {
    if (useSaveMeetingTemplate.getState().byMind[mindId] === opening) set(mindId, previous ?? null);
    throw error;
  }
}

async function templateDraftFromHeadings(mindId: string): Promise<SkillDraft> {
  const app = useAppStore.getState();
  await app.openMind(mindId);
  showNotesOf(mindId);
  const note = await noteOf(mindId);
  if (!note) throw new Error(translateNow("meetings.mark.noNote"));
  const title = app.minds.find((mind) => mind.id === mindId)?.title?.trim();
  const headings: string[] = [];
  // A write-up's sections are on the page itself. Headings inside an Answer or a quoted document belong to it.
  note.editor.state.doc.forEach((block, offset) => {
    if (block.type.name !== "heading") return;
    const text = block.textContent.trim();
    if (text && !(offset === 0 && title === text)) headings.push(text);
  });
  const guidance = translateNow("meetings.template.sectionGuidance");
  return {
    name: "",
    description: translateNow("meetings.template.draftWhen"),
    steps: headings.length
      ? [guidance, "", ...headings.map((text) => `- **${text}**`)].join("\n")
      : "",
  };
}

export const templateSaved = (mindId: string, name: string) =>
  set(mindId, { phase: "saved", name });

export const closeSaveTemplate = (mindId: string) => set(mindId, null);
