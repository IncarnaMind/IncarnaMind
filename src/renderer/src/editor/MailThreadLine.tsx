import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useSyncExternalStore } from "react";
import type * as Y from "yjs";
import {
  checkMailThread,
  mailThreadChecked,
  observeMailThreadChecked,
} from "../../../shared/mailThread";
import { mindCheckOf } from "../../../shared/mindCheck";
import { ProblemLine } from "../components/ProblemLine";
import { useT } from "../i18n";
import { startCheckAsking } from "../mindCheck";
import { mailThreadOnPage } from "./mailThread";

/** Says that the mail thread below the User's draft is left out of their check, and checks it too. */
export function MailThreadLine({
  editor,
  doc,
  mindId,
  running,
}: {
  editor: Editor;
  doc: Y.Doc;
  mindId: string;
  running: boolean;
}) {
  const t = useT();
  const checked = useSyncExternalStore(
    (listener) => observeMailThreadChecked(doc, listener),
    () => mailThreadChecked(doc),
  );
  const hasThread = useEditorState({
    editor,
    selector: ({ editor: current }) => mailThreadOnPage(current.state.doc).size > 0,
  });
  if (checked || !hasThread) return null;
  return (
    <ProblemLine
      testId="check-mail-thread"
      className="check-card-note"
      role="status"
      action={{
        label: t("checks.mailThread.check"),
        testId: "check-mail-thread-check",
        disabled: running,
        onClick: () => {
          checkMailThread(doc);
          if (mindCheckOf(doc) !== null) void startCheckAsking(mindId);
        },
      }}
    >
      {t("checks.mailThread")}
    </ProblemLine>
  );
}
