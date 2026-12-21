import {
  isNoteConversationClient,
  isSealedCheckClient,
} from "../../../../core/agents/clientDefinitions";
import type { AgentClient } from "../../../../core/api";
import type { Language } from "../../../../core/language";
import { clientInSentence } from "../../../../shared/agentNames";
import { useGap, useLanguage, useT } from "../../i18n";
import { dialogTextClass } from "../ui";
import { clientName } from "./agentWords";

/** Joins one or more app names cleanly in English ("A and B", "A, B and C") or Chinese ("A 和 B", "A、B 和 C"). */
export function joinAppNames(names: readonly string[], language: Language): string {
  if (names.length <= 1) return names[0] ?? "";
  if (language === "zh-CN") {
    if (names.length === 2) return `${names[0]} 和 ${names[1]}`;
    return `${names.slice(0, -1).join("、")} 和 ${names.at(-1)}`;
  }
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Shared Details lines for every AI that can hold a note's conversation (#4850): one shared line
 * explaining that note requests run on this computer with the AI's own settings and tools, plus
 * only the lines that genuinely differ by program (Claude Code and Codex background checks,
 * OpenCode's own servers, Qwen Code / managed settings limits, and asking for checks in the
 * conversation where a program cannot run sealed background checks).
 */
export function HostedConnectDetails({
  clients,
  testIdPrefix,
  includeOpenCodeServers = true,
}: {
  clients: readonly AgentClient[];
  testIdPrefix: string;
  includeOpenCodeServers?: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  const gap = useGap();
  const hosted = clients.filter((client) => isNoteConversationClient(client.id));
  if (hosted.length === 0) return null;

  const hostedName = (client: AgentClient) =>
    client.id === "codex" ? "Codex" : clientName(client, t);
  const hostedNames = hosted.map(hostedName);
  const claudeCode = hosted.find((client) => client.id === "claude-code");
  const codex = hosted.some((client) => client.id === "codex");
  const opencode = hosted.some((client) => client.id === "opencode");
  const qwenCode = hosted.find((client) => client.id === "qwen-code");
  const askCheck = hosted.filter((client) => !isSealedCheckClient(client.id));
  const askCheckNames = askCheck.map(hostedName);

  return (
    <>
      <p data-testid={`${testIdPrefix}-note-run`} className={dialogTextClass}>
        {hostedNames.length === 1
          ? t("agents.connect.noteRun", { agent: hostedNames[0] ?? "" })
          : t("agents.connect.noteRun.many", { agents: joinAppNames(hostedNames, language) })}
      </p>
      {claudeCode && (
        <div data-testid={`${testIdPrefix}-background`} className="flex flex-col gap-2.5">
          <p className={dialogTextClass}>
            {t("agents.connect.background", { agent: clientInSentence(claudeCode, t) })}
          </p>
          <p data-testid={`${testIdPrefix}-background-details`} className={dialogTextClass}>
            {t("agents.connect.background.details")}
          </p>
        </div>
      )}
      {codex && (
        <p data-testid={`${testIdPrefix}-background-codex`} className={dialogTextClass}>
          {t("agents.connect.background.codex")}
          {gap(t("agents.connect.background.codex"), t("agents.connect.background.codex.details"))}
          {t("agents.connect.background.codex.details")}
          {gap(t("agents.connect.background.codex.details"), t("agents.connect.codexInstructions"))}
          {t("agents.connect.codexInstructions")}
        </p>
      )}
      {opencode && includeOpenCodeServers && (
        <p data-testid={`${testIdPrefix}-opencode-servers`} className={dialogTextClass}>
          {t("agents.connect.opencodeServers")}
        </p>
      )}
      {qwenCode && (
        <p data-testid={`${testIdPrefix}-background-qwen`} className={dialogTextClass}>
          {qwenCode.sealedCheckBlocked === "managed-settings"
            ? t("agents.connect.background.managedSettings", {
                agent: clientInSentence(qwenCode, t),
              })
            : t("agents.connect.background.qwen")}
        </p>
      )}
      {askCheckNames.length > 0 && (
        <p data-testid={`${testIdPrefix}-ask-check`} className={dialogTextClass}>
          {askCheckNames.length === 1
            ? t("agents.connect.background.askCheck", { agent: askCheckNames[0] ?? "" })
            : t("agents.connect.background.askCheck.many", {
                agents: joinAppNames(askCheckNames, language),
              })}
        </p>
      )}
    </>
  );
}
