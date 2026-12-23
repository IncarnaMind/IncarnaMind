import type * as Y from "yjs";
import { MIND_CONTENT_FIELD, MIND_PROPOSAL_REQUESTS_FIELD, MIND_SETTINGS_FIELD } from "../api";
import { isRecord } from "../errors";

export const ordered = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(ordered)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, ordered(value[key])]),
        )
      : value;

export function writtenIn(doc: Y.Doc, requests?: ReadonlySet<string>): string {
  return JSON.stringify(
    [...doc.share.keys()]
      .filter((name) => name !== MIND_SETTINGS_FIELD)
      .sort()
      .map((name) => {
        if (name === MIND_CONTENT_FIELD)
          return [name, doc.getXmlFragment(name).toString()] as const;
        const value = doc.getMap(name).toJSON();
        if (name === MIND_PROPOSAL_REQUESTS_FIELD && requests) {
          for (const request of requests) delete value[request];
        }
        return [name, ordered(value)] as const;
      })
      .filter(([, value]) => value !== "" && !(isRecord(value) && Object.keys(value).length === 0)),
  );
}
