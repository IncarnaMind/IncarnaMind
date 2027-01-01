import type { Database } from "../storage";

/** The name of a pairing's token in ../secrets. */
export const secretName = (pairingId: string) => `agent-pairing:${pairingId}`;

/**
 * Disconnects each AI in a database of an earlier day whose key isn't among `secretNames`, those
 * kept now: the User disconnected it since. Its key alone keeps out only the AI's own connections,
 * not the runs IncarnaMind starts. A copy made before an update can be from before AIs connected.
 */
export function disconnectWithoutKeys(
  db: Database,
  secretNames: ReadonlySet<string>,
  now: string,
): void {
  if (!db.get("SELECT 1 FROM sqlite_schema WHERE name = 'agent_pairings'")) return;
  for (const { id } of db.all<{ id: string }>(
    "SELECT id FROM agent_pairings WHERE deleted_at IS NULL",
  )) {
    if (!secretNames.has(secretName(id)))
      db.run("UPDATE agent_pairings SET deleted_at = ?, updated_at = ? WHERE id = ?", [
        now,
        now,
        id,
      ]);
  }
}
