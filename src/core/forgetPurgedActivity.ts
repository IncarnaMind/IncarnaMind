import type { Database } from "./storage";

/** Clears Note words from calls while retaining their effects and counts. */
export function forgetPurgedActivity(db: Database, at: string): void {
  db.run(
    `WITH affected AS MATERIALIZED (
    SELECT a.id, a.summary, a.effects,
      (SELECT json_group_array(json(CASE WHEN m.id IS NOT NULL THEN
        json_object('action', json_extract(e.value, '$.action'),
          'scope', json_object('kind', 'mind', 'mindId', m.id))
        ELSE e.value END))
       FROM json_each(a.effects) e
       LEFT JOIN minds m ON e.type = 'object'
         AND m.id = json_extract(e.value, '$.scope.mindId') AND m.purged_at IS NOT NULL
         AND json_extract(e.value, '$.scope.kind') = 'mind') AS cleaned
    FROM agent_activity a
    WHERE json_valid(a.effects) AND EXISTS (
      SELECT 1 FROM json_each(a.effects) e JOIN minds m
        ON e.type = 'object' AND m.id = json_extract(e.value, '$.scope.mindId')
          AND m.purged_at IS NOT NULL
      WHERE json_extract(e.value, '$.scope.kind') = 'mind'
    )
  )
  UPDATE agent_activity SET summary = '', updated_at = ?, effects = (SELECT cleaned FROM affected WHERE affected.id = agent_activity.id)
  WHERE id IN (SELECT id FROM affected WHERE summary <> '' OR effects <> cleaned)`,
    [at],
  );
}
