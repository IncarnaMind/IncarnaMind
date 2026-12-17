import type * as Y from "yjs";
import { resolveProposals } from "../../shared/proposals";
import { MIND_CONTENT_FIELD, MIND_PROPOSAL_REQUESTS_FIELD } from "../api";
import type { MindContent } from "../mindContent";
import { docOf } from "../proposals/merge";
import type { Database } from "../storage";

export function createBeforeAccept(
  db: Database,
  content: Pick<MindContent, "storedState">,
  requireMind: (input: unknown) => string,
  newest: (mindId: string) => { id: string } | undefined,
  save: (mindId: string, reason: string) => unknown,
) {
  return (input: unknown, requests: ReadonlySet<string>): void => {
    const mindId = requireMind(input);
    const last = newest(mindId);
    const data =
      last &&
      db.get<{ data: Uint8Array }>(
        "SELECT data FROM mind_checkpoints WHERE id = ? AND deleted_at IS NULL",
        [last.id],
      )?.data;
    if (!data || !sameBeforeAccept(content.storedState(mindId), data, requests))
      save(mindId, "accept");
  };
}

const visibleState = (doc: Y.Doc, requests: ReadonlySet<string>): string =>
  JSON.stringify(
    [...doc.share.keys()]
      .sort()
      .map((name) => [
        name,
        name === MIND_CONTENT_FIELD
          ? doc.getXmlFragment(name).toString()
          : Object.fromEntries(
              Object.entries(doc.getMap(name).toJSON()).filter(
                ([key]) => name !== MIND_PROPOSAL_REQUESTS_FIELD || !requests.has(key),
              ),
            ),
      ])
      .filter(([, value]) => value !== "" && JSON.stringify(value) !== "{}"),
  );

export function sameBeforeAccept(
  current: Uint8Array,
  saved: Uint8Array,
  requests: ReadonlySet<string>,
): boolean {
  const now = docOf(current);
  const previous = docOf(saved);
  try {
    resolveProposals(
      now.getXmlFragment(MIND_CONTENT_FIELD),
      (ref) => requests.has(ref.request),
      "reject",
    );
    return visibleState(now, requests) === visibleState(previous, requests);
  } finally {
    now.destroy();
    previous.destroy();
  }
}
