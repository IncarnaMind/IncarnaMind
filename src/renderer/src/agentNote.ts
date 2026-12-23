/**
 * What the app needs to know of the User's own AI (#3362): the agents connected, as their
 * pairings say, and the apps they can be set up in.
 */
import { useEffect, useState } from "react";
import type { AgentClient, AgentPairing, AgentSettings } from "../../core/api";
import { core } from "./core";
import { useAppStore } from "./store";
import { type Read, useRead } from "./useRead";

// The last read of each, so a step that shows them has them as it opens and its focus lands on
// its first choice, not on whatever was there before they came.
let pairingsRead: AgentPairing[] | null = null;
let settingsRead: AgentSettings | null = null;
let disconnectedNamesRead: Readonly<Record<string, string>> = {};
let clientsRead: AgentClient[] | null = null;

/** Current agent settings from core, kept live as `agents.changed` arrives (#4887). */
export function useAgentSettings(): AgentSettings | null {
  const reportError = useAppStore((state) => state.reportError);
  const [settings, setSettings] = useState<AgentSettings | null>(settingsRead);
  useEffect(() => {
    const keep = (next: AgentSettings) => {
      settingsRead = next;
      pairingsRead = next.pairings;
      disconnectedNamesRead = next.disconnectedNames ?? {};
      setSettings(next);
    };
    core.getAgents().then(keep, reportError);
    return core.on("agents.changed", keep);
  }, [reportError]);
  return settings;
}

/** The pairings there are, as Settings › AI lists them, kept as they change. */
export function useAgentPairings(): AgentPairing[] | null {
  const reportError = useAppStore((state) => state.reportError);
  const [pairings, setPairings] = useState<AgentPairing[] | null>(pairingsRead);
  useEffect(() => {
    const keep = (list: AgentPairing[], disconnected?: Record<string, string>) => {
      pairingsRead = list;
      disconnectedNamesRead = disconnected ?? {};
      setPairings(list);
    };
    core
      .getAgents()
      .then((settings) => keep(settings.pairings, settings.disconnectedNames), reportError);
    return core.on("agents.changed", (settings) =>
      keep(settings.pairings, settings.disconnectedNames),
    );
  }, [reportError]);
  return pairings;
}

export function useDisconnectedAgentNames(): Readonly<Record<string, string>> {
  const reportError = useAppStore((state) => state.reportError);
  const [names, setNames] = useState<Readonly<Record<string, string>>>(disconnectedNamesRead);
  useEffect(() => {
    const keep = (disconnected?: Record<string, string>) => {
      disconnectedNamesRead = disconnected ?? {};
      setNames(disconnectedNamesRead);
    };
    core.getAgents().then((settings) => keep(settings.disconnectedNames), reportError);
    return core.on("agents.changed", (settings) => keep(settings.disconnectedNames));
  }, [reportError]);
  return names;
}

/**
 * The pairings there are, read as a screen that depends on them reads: a read that failed is said
 * where it failed, with Try again; kept as they change once read.
 */
export function useAgentPairingsRead(): Read<AgentPairing[]> {
  const [changed, setChanged] = useState<AgentPairing[] | null>(null);
  useEffect(
    () =>
      core.on("agents.changed", (settings) => {
        pairingsRead = settings.pairings;
        setChanged(settings.pairings);
      }),
    [],
  );
  const read = useRead("The connected AI apps", () =>
    core.getAgents().then((settings) => {
      pairingsRead = settings.pairings;
      return settings.pairings;
    }),
  );
  if (changed) return { state: "ready", data: changed };
  return read.state === "loading" && pairingsRead ? { state: "ready", data: pairingsRead } : read;
}

/** The agents IncarnaMind can be set up in, those on this computer first (src/core/agents/clients.ts). */
export function useAgentClients(): Read<AgentClient[]> {
  // An app the User installed meanwhile is found as they come back to this window.
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    const back = () => setReturns((count) => count + 1);
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, []);
  const read = useRead(
    "The agents IncarnaMind can be set up in",
    () =>
      core.listAgentClients().then((list) => {
        clientsRead = list;
        return list;
      }),
    [returns],
  );
  return read.state === "loading" && clientsRead ? { state: "ready", data: clientsRead } : read;
}
