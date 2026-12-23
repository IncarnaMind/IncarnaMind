import { useEffect, useState } from "react";
import type { AgentPairing, CheckItem } from "../../core/api";
import { useConnectedAgentsRead } from "./askYourAi";
import { core } from "./core";
import { useAppStore } from "./store";

/**
 * The User's other programs that can check the item, in Settings' order, once `failed`, the client
 * whose check didn't finish, is known; null until they are read (#4995).
 */
export function useOtherCheckers(
  item: Exclude<CheckItem, { kind: "reply" }>,
  failed: string | null,
): readonly AgentPairing[] | null {
  const [checkers, setCheckers] = useState<readonly AgentPairing[] | null>(null);
  const connected = useConnectedAgentsRead(null);
  const asked = JSON.stringify(item);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again as the User connects or disconnects one.
  useEffect(() => {
    if (failed === null) return setCheckers(null);
    let current = true;
    core.listItemCheckers(JSON.parse(asked)).then((all) => {
      if (current) setCheckers(all.filter(({ client }) => client !== failed));
    }, useAppStore.getState().reportError);
    return () => {
      current = false;
    };
  }, [asked, failed, connected]);
  return checkers;
}
