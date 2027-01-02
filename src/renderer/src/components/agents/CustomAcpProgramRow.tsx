/**
 * "Another program…" row in Settings › AI (#4049, ADR-0022, ADR-0026): lets the User enter the
 * command that starts any ACP v1 command-line AI (e.g. `mytool acp`), probes `initialize` without
 * a shell, shows a plain problem when it cannot run in a Note, or saves and offers it for Note
 * conversations (never sealed background Checks).
 */
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { AgentSettings, CustomAcpProbeResult, LibraryGroup } from "../../../../core/api";
import { core } from "../../core";
import { useT } from "../../i18n";
import { ProblemLine, ProblemMark } from "../ProblemLine";
import { SettingsRow, SettingsSwitch } from "../settings/SettingsGroup";
import { buttonStyle, fieldClass } from "../ui";
import { AgentMark } from "./AgentMark";
import { setupProblem } from "./agentWords";
import { ProgramFoldersControl } from "./PairingFolders";

type Translate = ReturnType<typeof useT>;

function probeProblemText(result: CustomAcpProbeResult, t: Translate): string | null {
  switch (result.kind) {
    case "ready":
      return null;
    case "invalid-command":
      return t(`agents.customAcp.problem.${result.reason}`);
    case "missing":
      return t("agents.customAcp.problem.missing", { program: result.program });
    case "no-acp":
      return t("agents.customAcp.problem.noAcp");
    case "wrong-protocol":
      return t("agents.customAcp.problem.wrongProtocol", { found: result.found });
    case "no-session-server":
      return t("agents.customAcp.problem.noSessionServer");
    case "failed":
      return t("agents.customAcp.problem.failed");
  }
}

export interface CustomAcpProgramRowProps {
  settings: AgentSettings;
  folders: readonly LibraryGroup[];
  canKeepKey?: boolean;
  hidden?: boolean;
  focusEditOnMount?: boolean;
  onConfigured?(): void;
  onFocused?(): void;
  onSecretStorageError?(): void;
  onSettingsChange(next: AgentSettings): void;
}

export function CustomAcpProgramRow({
  settings,
  folders,
  canKeepKey = true,
  hidden = false,
  focusEditOnMount = false,
  onConfigured,
  onFocused,
  onSecretStorageError,
  onSettingsChange,
}: CustomAcpProgramRowProps) {
  const { customAcpCommand: savedCommand = null } = settings;
  const pairing = settings.pairings.find((each) => each.client === "custom-acp");
  const ticked = settings.hostedEnabled?.includes("custom-acp") ?? false;
  const t = useT();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(savedCommand ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const returnFocus = useRef(false);
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (focusEditOnMount) {
      editButtonRef.current?.focus();
      onFocused?.();
    }
  }, [focusEditOnMount, onFocused]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      (editButtonRef.current ?? openButtonRef.current)?.focus();
    }
  }, [editing]);

  useEffect(() => {
    if (!busy && editing && problem !== null) inputRef.current?.focus();
  }, [busy, editing, problem]);

  const configured = savedCommand !== null && savedCommand.trim() !== "";
  const label = configured
    ? pairing?.name || t("agents.customAcp.title")
    : t("agents.customAcp.title");

  const openEditor = () => {
    setDraft(savedCommand ?? "");
    setProblem(null);
    setEditing(true);
  };

  const cancelEditor = () => {
    returnFocus.current = true;
    setEditing(false);
    setProblem(null);
    setDraft(savedCommand ?? "");
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !canKeepKey) return;
    setBusy(true);
    setProblem(null);
    try {
      const { result, settings: updated } = await core.setCustomAcpCommand(draft);
      onSettingsChange(updated);
      if (result.kind === "ready" || result.kind === "cleared") {
        if (result.kind === "ready" && !configured) onConfigured?.();
        returnFocus.current = true;
        setEditing(false);
        setDraft(result.kind === "ready" ? result.command : "");
      } else {
        setProblem(probeProblemText(result, t));
      }
    } catch (error) {
      setProblem(setupProblem(error, t));
      onSecretStorageError?.();
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const { settings: updated } = await core.setCustomAcpCommand(null);
      onSettingsChange(updated);
      setEditing(false);
      setDraft("");
    } catch (error) {
      setProblem(setupProblem(error, t));
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (next: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      onSettingsChange(await core.setOwnAiProgram("custom-acp", next));
    } catch (error) {
      setProblem(setupProblem(error, t));
      if (next) onSecretStorageError?.();
    } finally {
      setBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      cancelEditor();
    } else if (event.key === "Enter" && event.nativeEvent.isComposing) {
      event.preventDefault();
    }
  };

  return (
    <SettingsRow
      hidden={hidden}
      data-testid="custom-acp-row"
      data-configured={configured ? "true" : "false"}
      data-ticked={ticked ? "true" : "false"}
      align={configured ? "start" : "center"}
      leading={<AgentMark id={configured ? "custom-acp" : "other"} name={label} />}
      label={label}
      detail={
        configured ? (
          <span className="flex flex-col gap-0.5">
            <span data-testid="custom-acp-command-shown" className="font-mono text-small text-ink">
              {savedCommand}
            </span>
            <span data-testid="custom-acp-consent">{t("agents.programs.consent.customAcp")}</span>
          </span>
        ) : (
          <span>{t("agents.customAcp.detail")}</span>
        )
      }
      control={
        configured ? (
          <SettingsSwitch
            checked={ticked}
            disabled={busy || (!ticked && !canKeepKey)}
            onChange={() => void handleToggle(!ticked)}
            testId="custom-acp-toggle"
            ariaLabel={t("agents.programs.toggleAria", { agent: label })}
          />
        ) : !editing ? (
          <button
            ref={openButtonRef}
            type="button"
            data-testid="custom-acp-open"
            onClick={openEditor}
            className={buttonStyle("secondary", "sm")}
          >
            {t("agents.customAcp.add")}
          </button>
        ) : undefined
      }
    >
      {configured && ticked && pairing && !editing && (
        <ProgramFoldersControl pairing={pairing} folders={folders} />
      )}
      {configured && !editing && (
        <div className="flex flex-wrap items-center gap-3 ps-11">
          <button
            ref={editButtonRef}
            type="button"
            data-testid="custom-acp-edit"
            disabled={busy}
            onClick={openEditor}
            className="rounded-sm py-0.5 text-small leading-[18px] text-ink-secondary hover:text-ink disabled:opacity-50"
          >
            {t("agents.customAcp.change")}
          </button>
          <button
            type="button"
            data-testid="custom-acp-remove"
            disabled={busy}
            onClick={() => void handleRemove()}
            className="rounded-sm py-0.5 text-small leading-[18px] text-ink-secondary hover:text-ink disabled:opacity-50"
          >
            {t("agents.customAcp.remove")}
          </button>
        </div>
      )}

      {editing && (
        <form
          onSubmit={(event) => void handleSubmit(event)}
          data-testid="custom-acp-form"
          className="flex flex-col gap-2 ps-11"
        >
          <label htmlFor={inputId} className="text-small leading-[18px] text-ink-secondary">
            {t("agents.customAcp.commandLabel")}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              id={inputId}
              type="text"
              data-testid="custom-acp-input"
              value={draft}
              disabled={busy}
              aria-invalid={problem !== null || undefined}
              placeholder={t("agents.customAcp.placeholder")}
              onChange={(event) => {
                setDraft(event.target.value);
                if (problem !== null) setProblem(null);
              }}
              onKeyDown={handleKeyDown}
              className={`min-w-48 flex-1 font-mono ${fieldClass}`}
            />
            <button
              type="submit"
              data-testid="custom-acp-submit"
              disabled={busy || !canKeepKey}
              className={buttonStyle("primary", "sm")}
            >
              {t(busy ? "agents.customAcp.checking" : "agents.customAcp.use")}
            </button>
            <button
              type="button"
              data-testid="custom-acp-cancel"
              disabled={busy}
              onClick={cancelEditor}
              className={buttonStyle("secondary", "sm")}
            >
              {t("agents.connect.cancel")}
            </button>
          </div>
          <p
            data-testid="custom-acp-form-consent"
            className="text-small leading-[18px] text-ink-meta"
          >
            {t("agents.programs.consent.customAcp")}
          </p>
        </form>
      )}

      {problem && (
        <div className="mt-1 ps-11">
          <ProblemLine testId="custom-acp-problem">
            <ProblemMark />
            {problem}
          </ProblemLine>
        </div>
      )}
    </SettingsRow>
  );
}
