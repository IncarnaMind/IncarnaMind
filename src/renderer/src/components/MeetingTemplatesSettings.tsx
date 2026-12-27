import { useEffect, useRef, useState } from "react";
import type { Skill, SkillDraft, SkillImportError, SkillImportPreview } from "../../../core/api";
import { newestReads } from "../../../core/newest";
import type { SkillPickKind } from "../../../shared/bridge";
import { core } from "../core";
import { logCaught } from "../errorLog";
import { errorMessage } from "../errors";
import { useLanguage, useT } from "../i18n";
import { pickSkill, removedBuiltInsLine, skillTitle } from "../skills";
import { useAppStore } from "../store";
import { ArchiveIcon, ExportLineIcon, FolderLineIcon } from "./icons";
import { MeetingTemplateEditor } from "./MeetingTemplateEditor";
import { MeetingTemplateRow } from "./MeetingTemplateRow";
import {
  type TemplateExported,
  TemplateExportStatus,
  TemplateImportError,
  TemplatePreview,
} from "./MeetingTemplateTransfer";
import { MenuItemParts } from "./MenuItemParts";
import { SettingsGroup } from "./settings/SettingsGroup";
import { buttonStyle, menuClass, menuItemClass } from "./ui";
import { usePopoverMenu } from "./usePopoverMenu";

/** What the editor in Settings is for: a new meeting template, or changing one of the User's. */
type Editing = { kind: "new-meeting" } | { kind: "edit"; skill: Skill; draft: SkillDraft };

const NEW_TEMPLATE: SkillDraft = { name: "", description: "", steps: "" };

/**
 * Settings → Meetings → Meeting templates: built-in and custom meeting
 * templates, each turned on or off, with a ⋯ menu (Edit, Fill sections my notes
 * don't cover, Export as zip, Duplicate a built-in one as your own, Remove).
 */
export function MeetingTemplatesSettings() {
  const t = useT();
  const language = useLanguage();
  const skills = useAppStore((state) => state.skills);
  const restoreBuiltInSkills = useAppStore((state) => state.restoreBuiltInSkills);
  const removedBuiltIns = useRemovedBuiltIns();
  const importMenu = usePopoverMenu();
  const [busy, setBusy] = useState<"reading" | "importing" | null>(null);
  const [preview, setPreview] = useState<SkillImportPreview | null>(null);
  const [error, setError] = useState<SkillImportError | string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  // Each editor asked for (Edit, New): a draft read before a later one is asked for doesn't open over it (#2302).
  const [editorAsked] = useState(() => newestReads());
  // A save that lands once another editor is open leaves that one open.
  const close = (editor: Editing) => setEditing((now) => (now === editor ? null : now));
  const [exported, setExported] = useState<TemplateExported | null>(null);
  // A preview left open when Settings closes is forgotten.
  const pending = useRef<string | null>(null);
  pending.current = preview?.importId ?? null;
  useEffect(
    () => () => {
      if (pending.current) core.cancelSkillImport(pending.current).catch(() => undefined);
    },
    [],
  );

  const choose = async (kind: SkillPickKind) => {
    setError(null);
    let path: string | null;
    try {
      path = await pickSkill(kind);
    } catch (failure) {
      setError(errorMessage(failure, t));
      return;
    }
    if (!path) return;
    if (preview) core.cancelSkillImport(preview.importId).catch(() => undefined);
    setPreview(null);
    setBusy("reading");
    try {
      const check = await core.previewSkillImport(path);
      if (!check.ok) setError(check.error);
      else if (!check.preview.meetingTemplate) {
        await core.cancelSkillImport(check.preview.importId);
        setError(t("meetings.template.importOther"));
      } else setPreview(check.preview);
    } catch (failure) {
      setError(errorMessage(failure, t));
    } finally {
      setBusy(null);
    }
  };

  const confirm = async (importId: string) => {
    setBusy("importing");
    try {
      await core.importSkill(importId);
      setPreview(null);
    } catch (failure) {
      setPreview(null);
      setError(errorMessage(failure, t));
    } finally {
      setBusy(null);
    }
  };

  const cancel = (importId: string) => {
    core.cancelSkillImport(importId).catch(() => undefined);
    setPreview(null);
  };

  const edit = async (skill: Skill) => {
    const newest = editorAsked();
    setError(null);
    try {
      const draft = await core.getSkillDraft(skill.id);
      if (newest()) setEditing({ kind: "edit", skill, draft });
    } catch (failure) {
      setError(errorMessage(failure, t));
    }
  };

  const exportZip = async (skill: Skill) => {
    setExported(null);
    try {
      const result = await core.saveSkillExport(skill.id);
      if (result.status === "saved") {
        const { name, path, folder, inDefaultFolder } = result.file;
        setExported({ kind: "saved", name, path, folder, inDefaultFolder });
      } else if (result.status === "not-allowed") {
        setExported({
          kind: "not-allowed",
          skill,
          linkedFolderId: result.linkedFolderId,
          folder: result.linkedFolderPath.split(/[\\/]/).at(-1) ?? result.linkedFolderPath,
        });
      }
    } catch (failure) {
      setExported({ kind: "failed", message: errorMessage(failure, t) });
    }
  };

  const meetings = skills.filter((skill) => skill.meetingTemplate);
  const removedMeetings = removedBuiltIns;

  return (
    <div data-testid="skills-meetings" className="mt-3 flex flex-col items-stretch gap-3">
      {meetings.length > 0 && (
        <SettingsGroup>
          {meetings.map((skill) =>
            editing?.kind === "edit" && editing.skill.id === skill.id ? (
              <div key={skill.id} className="p-3">
                <MeetingTemplateEditor
                  testId="skill-editor"
                  initial={editing.draft}
                  title={t("skills.edit.edit", { name: skillTitle(skill.name, t) })}
                  save={(draft) => core.updateSkill(skill.id, draft)}
                  onSaved={() => close(editing)}
                  onCancel={() => close(editing)}
                />
              </div>
            ) : (
              <MeetingTemplateRow
                key={skill.id}
                skill={skill}
                onEdit={(each) => void edit(each)}
                onExport={exportZip}
              />
            ),
          )}
        </SettingsGroup>
      )}
      {editing?.kind === "new-meeting" ? (
        <MeetingTemplateEditor
          testId="meeting-template-editor"
          initial={NEW_TEMPLATE}
          title={t("skills.settings.newMeeting")}
          save={(draft) => core.createSkill({ ...draft, meetingTemplate: true })}
          onSaved={() => close(editing)}
          onCancel={() => close(editing)}
        />
      ) : (
        <button
          type="button"
          data-testid="meeting-template-new"
          className={buttonStyle("secondary", "sm")}
          onClick={() => {
            editorAsked();
            setEditing({ kind: "new-meeting" });
          }}
        >
          {t("skills.settings.newMeeting")}
        </button>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          {...importMenu.buttonProps}
          type="button"
          data-testid="skill-import"
          disabled={busy !== null || preview !== null}
          className={buttonStyle("secondary", "sm")}
        >
          <ExportLineIcon />
          {t("skills.settings.import")}
        </button>
        <div
          {...importMenu.menuProps}
          role="menu"
          aria-label={t("skills.settings.import")}
          data-testid="skill-import-menu"
          className={menuClass}
        >
          {importMenu.open && (
            <>
              <button
                type="button"
                role="menuitem"
                data-testid="skill-import-folder"
                onClick={() => {
                  importMenu.close();
                  void choose("folder");
                }}
                className={`${menuItemClass} pl-2`}
              >
                <MenuItemParts icon={FolderLineIcon} label={t("skills.import.folder")} />
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="skill-import-zip"
                onClick={() => {
                  importMenu.close();
                  void choose("zip");
                }}
                className={`${menuItemClass} pl-2`}
              >
                <MenuItemParts icon={ArchiveIcon} label={t("skills.import.zip")} />
              </button>
            </>
          )}
        </div>
      </div>
      {busy === "reading" && (
        <p className="text-ui leading-5 text-ink-meta">{t("skills.import.reading")}</p>
      )}
      {error && <TemplateImportError error={error} />}
      {exported && <TemplateExportStatus exported={exported} onExport={exportZip} />}
      {preview && (
        <TemplatePreview
          preview={preview}
          importing={busy === "importing"}
          onImport={() => void confirm(preview.importId)}
          onCancel={() => cancel(preview.importId)}
        />
      )}
      {removedMeetings.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            data-testid="skill-restore-built-ins"
            title={removedBuiltInsLine(removedMeetings, t, language)}
            disabled={busy !== null}
            onClick={() => void restoreBuiltInSkills()}
            className={buttonStyle("secondary", "sm")}
          >
            {t("skills.settings.restoreBuiltIns")}
          </button>
        </div>
      )}
    </div>
  );
}

function useRemovedBuiltIns(): string[] {
  const [removed, setRemoved] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    const refresh = () => {
      core
        .listRemovedBuiltInSkills({ meetingTemplatesOnly: true })
        .then((names) => {
          if (current) setRemoved(names);
        })
        .catch(logCaught);
    };
    refresh();
    const stop = core.on("skills.changed", refresh);
    return () => {
      current = false;
      stop();
    };
  }, []);
  return removed;
}
