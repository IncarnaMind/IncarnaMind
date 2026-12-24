import type { Skill } from "../../../core/api";
import { core } from "../core";
import { useT } from "../i18n";
import { skillDescription, skillShortLine, skillTitle } from "../skills";
import { useAppStore } from "../store";
import { DetailsLine } from "./DetailsLine";
import {
  DuplicateIcon,
  ExportLineIcon,
  type Icon,
  MoreLineIcon,
  PencilLineIcon,
  SparkLineIcon,
  TrashLineIcon,
} from "./icons";
import { MenuItemParts } from "./MenuItemParts";
import { MetaLine } from "./MetaLine";
import { SettingsRow, SettingsSwitch } from "./settings/SettingsGroup";
import {
  dangerItemClass,
  iconButtonClass,
  menuClass,
  menuItemClass,
  menuRuleClass,
  tallMenuItemClass,
} from "./ui";
import { usePopoverMenu } from "./usePopoverMenu";

export function MeetingTemplateRow({
  skill,
  onEdit,
  onExport,
}: {
  skill: Skill;
  onEdit(skill: Skill): void;
  onExport(skill: Skill): void;
}) {
  const t = useT();
  const menu = usePopoverMenu();
  const setSkillEnabled = useAppStore((state) => state.setSkillEnabled);
  const removeSkill = useAppStore((state) => state.removeSkill);
  const duplicateSkill = useAppStore((state) => state.duplicateSkill);
  const details = [
    skill.license && t("skills.settings.license", { license: skill.license }),
  ].filter(Boolean);
  const short = skillShortLine(skill, t);
  const label = t("skills.settings.actions", { name: skillTitle(skill.name, t) });
  const choose = (action: () => void) => () => {
    menu.close();
    action();
  };
  const item = (testId: string, icon: Icon, text: string, action: () => void, red = false) => (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={choose(action)}
      className={`${menuItemClass} pl-2${red ? ` ${dangerItemClass}` : ""}`}
    >
      <MenuItemParts icon={icon} label={text} />
    </button>
  );

  const dimmed = skill.enabled ? undefined : "opacity-60";

  return (
    <SettingsRow
      data-testid="skill-item"
      data-skill-name={skill.name}
      data-enabled={skill.enabled}
      data-built-in={skill.builtIn}
      label={<span className={`block truncate ${dimmed ?? ""}`}>{skillTitle(skill.name, t)}</span>}
      detail={
        <div className={dimmed}>
          {short ? (
            <DetailsLine
              testId={`skill-description-${skill.name}`}
              details={<p>{skillDescription(skill, t)}</p>}
            >
              {short}
            </DetailsLine>
          ) : (
            <p className="line-clamp-1" title={skillDescription(skill, t)}>
              {skillDescription(skill, t)}
            </p>
          )}
          {details.length > 0 && <MetaLine parts={details} />}
        </div>
      }
      control={
        <>
          <button
            {...menu.buttonProps}
            type="button"
            data-testid="skill-menu"
            aria-label={label}
            title={label}
            className={iconButtonClass}
          >
            <MoreLineIcon />
          </button>
          <div
            {...menu.menuProps}
            role="menu"
            aria-label={label}
            data-testid="skill-actions"
            className={menuClass}
          >
            {menu.open && (
              <>
                {!skill.builtIn &&
                  item("skill-edit", PencilLineIcon, t("skills.settings.edit"), () =>
                    onEdit(skill),
                  )}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={skill.meetingFillUncovered !== false}
                  data-testid="meeting-template-fill-uncovered"
                  className={`${tallMenuItemClass} pl-2`}
                  onClick={choose(() => {
                    void core
                      .setMeetingTemplateFillUncovered(
                        skill.id,
                        skill.meetingFillUncovered === false,
                      )
                      .catch(useAppStore.getState().reportError);
                  })}
                >
                  <MenuItemParts
                    icon={SparkLineIcon}
                    label={t("skills.settings.meetingFillUncovered")}
                    checked={skill.meetingFillUncovered !== false}
                  />
                </button>
                {item("skill-export", ExportLineIcon, t("skills.settings.export"), () =>
                  onExport(skill),
                )}
                {skill.builtIn &&
                  item("skill-duplicate", DuplicateIcon, t("skills.settings.duplicate"), () => {
                    void duplicateSkill(skill.id);
                  })}
                <div className={menuRuleClass} />
                {item(
                  "skill-remove",
                  TrashLineIcon,
                  t("skills.settings.remove"),
                  () => {
                    void removeSkill(skill.id);
                  },
                  true,
                )}
              </>
            )}
          </div>
          <SettingsSwitch
            checked={skill.enabled}
            onChange={(on) => void setSkillEnabled(skill.id, on)}
            testId="skill-enabled"
            ariaLabel={t("skills.settings.enabled", { name: skillTitle(skill.name, t) })}
          />
        </>
      }
    />
  );
}
