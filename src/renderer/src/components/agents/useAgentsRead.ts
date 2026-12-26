import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentClient, AgentSettings } from "../../../../core/api";
import { refreshClaudeCodeInstallAvailability } from "../../claudeCodeInstall";
import { core } from "../../core";

export interface AgentsRead {
  settings: AgentSettings | null;
  /** The agents' settings couldn't be read: Your AI says so, and the rest of the page shows. */
  failed: boolean;
  /** The agents IncarnaMind can be set up in; none listed when they couldn't be read. */
  clients: readonly AgentClient[] | null;
  /** The agents to connect couldn't be listed: where the list goes, one line says so. */
  clientsFailed: boolean;
  /**
   * Connecting is off with an agent connected, so the switch shows; once shown it stays while
   * Settings is open, a provider's page and back included, not going from under the pointer.
   */
  switchShown: boolean;
  setSettings(settings: AgentSettings): void;
  /** Reads again what couldn't be read. */
  retry(): void;
  /** Whether the list of installed programs is currently refreshing. */
  refreshing?: boolean;
  /** Re-scans PATH and login-shell PATH for installed programs without restarting. */
  refreshClients?(): void;
}

/** What Your AI shows, read with the rest of Settings › AI and kept as it changes. */
export function useAgentsRead(): AgentsRead {
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [clients, setClients] = useState<readonly AgentClient[] | null>(null);
  const [clientsFailed, setClientsFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [switchShown, setSwitchShown] = useState(false);
  const listSeq = useRef(0);
  if (
    !switchShown &&
    settings &&
    !settings.enabled &&
    settings.pairings.some((each) => !(settings.tickedOnly ?? []).includes(each.id))
  ) {
    setSwitchShown(true);
  }
  // A failed read stays said until one succeeds: the page doesn't go blank while Try again waits.
  const read = useCallback(() => {
    core.getAgents().then(
      (next) => {
        setSettings(next);
        setFailed(false);
      },
      (failure: unknown) => {
        console.error("Couldn't read the agents' settings for Settings › AI:", failure);
        setFailed(true);
      },
    );
  }, []);
  const list = useCallback((refresh = false) => {
    const seq = ++listSeq.current;
    setRefreshing(true);
    core.listAgentClients(refresh ? { refresh: true } : undefined).then(
      (next) => {
        if (seq !== listSeq.current) return;
        setClients(next);
        setClientsFailed(false);
        setRefreshing(false);
        if (refresh) refreshClaudeCodeInstallAvailability();
      },
      (failure: unknown) => {
        if (seq !== listSeq.current) return;
        console.error("Couldn't list the agents to connect for Settings › AI:", failure);
        setClients((shown) => shown ?? []);
        setClientsFailed(true);
        setRefreshing(false);
      },
    );
  }, []);
  const refreshClients = useCallback(() => list(true), [list]);
  useEffect(() => {
    const onFocus = () => list();
    read();
    list();
    const offAgents = core.on("agents.changed", (next) => {
      setFailed(false);
      setSettings(next);
      list();
    });
    const offInstall = core.on("claudeCodeInstall.changed", (next) => {
      if (next.kind === "awaiting-sign-in" || next.kind === "signed-in" || next.kind === "idle") {
        list();
      }
    });
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      offAgents();
      offInstall();
    };
  }, [read, list]);
  const retry = () => {
    if (failed) read();
    if (clientsFailed) list(true);
  };
  return {
    settings,
    failed,
    clients,
    clientsFailed,
    switchShown,
    setSettings,
    retry,
    refreshing,
    refreshClients,
  };
}
