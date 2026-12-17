import type * as Y from "yjs";
import { keepingAppliedChange } from "../../../shared/appliedChangeRecord";
import type { EditCause } from "../../api";
import type { MindContent } from "../../mindContent";

const BY_THE_USER = Symbol("the User's decision");

/**
 * The Check's content: its own writes keep an applied change's Undo, so marking the sentences of
 * notes that landed with the Note's tab closed doesn't take it away (#4319). A write `byTheUser`
 * is the User's, an edit since.
 */
export function checkWrites<C extends Pick<MindContent, "edit">>(content: C): C {
  const edit = <T>(
    mindId: string,
    change: (blocks: Y.XmlFragment) => T,
    origin?: unknown,
    cause?: EditCause,
  ): T =>
    origin === BY_THE_USER
      ? content.edit(mindId, change, undefined, cause)
      : content.edit(
          mindId,
          (blocks) => keepingAppliedChange(blocks, () => change(blocks)),
          origin,
          cause,
        );
  return { ...content, edit };
}

/** `content` writing what the User asked for through the Check, such as the source they chose. */
export const byTheUser = (content: Pick<MindContent, "edit">): Pick<MindContent, "edit"> => ({
  edit: <T>(mindId: string, change: (blocks: Y.XmlFragment) => T): T =>
    content.edit(mindId, change, BY_THE_USER),
});
