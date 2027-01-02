import { useEffect, useRef, useState } from "react";
import type { AgentClient, AgentPairing } from "../../../../core/api";
import { agentNameMatches, agentsShown } from "../../agentList";
import { useT } from "../../i18n";
import { SearchField } from "../SearchField";
import { clientName } from "./agentWords";

/** Search every action on the page before separating programs, connections and offers. */
export function useAgentFinder(
  clients: readonly AgentClient[] | null,
  connected: readonly AgentPairing[],
  expanded: boolean,
  focus: boolean,
) {
  const t = useT();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const open = expanded && clients !== null;
  useEffect(() => {
    if (!open) setQuery("");
    else if (focus) input.current?.focus();
  }, [open, focus]);

  const text = open ? query.trim() : "";
  const searching = text !== "";
  const shown = agentsShown(clients ?? [], text, (client) => clientName(client, t));
  const matches = new Set<string>(shown.map((client) => client.id));
  const customAcpTerms = [
    t("agents.customAcp.title"),
    t("agents.customAcp.detail"),
    "Another program",
    "ACP",
    "command",
  ];
  if (customAcpTerms.some((name) => agentNameMatches(name, text))) {
    matches.add("custom-acp");
  }
  const otherMatches = [t("agents.client.other"), "Other agent"].some((name) =>
    agentNameMatches(name, text),
  );
  const named = connected.filter((pairing) => agentNameMatches(pairing.name, text));
  for (const pairing of named) {
    if (pairing.client) matches.add(pairing.client);
  }
  const showClient = (id: string) => !searching || matches.has(id);
  const showPairing = (pairing: AgentPairing) =>
    !searching ||
    named.includes(pairing) ||
    (!!pairing.client && pairing.client !== "other" && matches.has(pairing.client));
  const unmatched =
    searching &&
    named.length === 0 &&
    !matches.has("custom-acp") &&
    shown.every((client) => client.id === "other" && !otherMatches);

  const search = open && (
    <div data-testid="agents-clients" className="flex flex-col gap-2">
      <div data-later-focus>
        <SearchField
          value={query}
          onChange={setQuery}
          label={t("agents.find")}
          inputRef={input}
          testId="agents-list-search"
          className="h-8"
        />
      </div>
      {unmatched && (
        <p data-testid="agents-list-none" className="px-1 text-ui leading-5 text-ink-meta">
          {t("agents.find.none", { query: text })}
        </p>
      )}
    </div>
  );
  return { search, searching, shown, showClient, showPairing };
}
