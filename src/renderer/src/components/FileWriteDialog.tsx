import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FileWriteRequest } from "../../../core/api";
import { core } from "../core";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import { folderName } from "../linkedFolders";
import { chooseOutputLocation, defaultFolderLabel } from "../outputFiles";
import { repeatedClick } from "../repeatedClick";
import { useAppStore } from "../store";
import { PathText } from "./PathText";
import { ProblemLine } from "./ProblemLine";
import {
  buttonClass,
  dialogActionsClass,
  dialogBodyClass,
  dialogClass,
  dialogTextClass,
  dialogTitleClass,
  hintClass,
  primaryButtonClass,
} from "./ui";
import { useModal } from "./useModal";

/**
 * Asks once before a save that needs the User's answer (the core raises the
 * question and waits): where new files go, when none is chosen and the
 * default, Documents › IncarnaMind, can't take them, saying why; or
 * whether it may add files to a Linked folder, the first time a file would go
 * inside one. Esc cancels the first, which saves nothing; the second is
 * remembered, so it must be answered.
 */
export function FileWriteDialog() {
  const t = useT();
  const [queue, setQueue] = useState<FileWriteRequest[]>([]);
  const [failed, setFailed] = useState<{ requestId: string; words: string } | null>(null);
  const resolved = useRef(new Set<string>());

  useEffect(() => {
    const add = (requests: readonly FileWriteRequest[]) =>
      setQueue((current) => [
        ...current,
        ...requests.filter((request) =>
          current.every((queued) => queued.requestId !== request.requestId),
        ),
      ]);
    const stopRequested = core.on("fileWrite.requested", (request) => add([request]));
    const stopResolved = core.on("fileWrite.resolved", ({ requestId }) => {
      resolved.current.add(requestId);
      setQueue((current) => current.filter((request) => request.requestId !== requestId));
      setFailed((current) => (current?.requestId === requestId ? null : current));
    });
    // Questions raised before this window was listening.
    core.listFileWriteRequests().then(add, () => undefined);
    return () => {
      stopRequested();
      stopResolved();
    };
  }, []);

  const request = queue[0];
  const problem = failed && failed.requestId === request?.requestId ? failed.words : null;
  const decline = useRef<HTMLButtonElement>(null);
  const dialog = useModal(request !== undefined, { initialFocus: decline });
  // As in ConsentDialog: a second press never allows the next question unread (#5175).
  const asked = request?.requestId;
  useLayoutEffect(() => {
    if (asked) decline.current?.focus();
  }, [asked]);

  // Closes at once, before the save goes on, so the focus is back where the save was asked from.
  const respond = async (accept: boolean) => {
    if (!request) return;
    setFailed(null);
    setQueue((current) => current.filter((queued) => queued.requestId !== request.requestId));
    try {
      await core.respondToFileWrite(request.requestId, accept);
    } catch (failure) {
      // The core ends the request on a No, kept or not, and on a Yes it could keep.
      if (!accept || resolved.current.has(request.requestId)) {
        useAppStore.getState().reportError(failure);
        return;
      }
      setQueue((current) => [
        request,
        ...current.filter((queued) => queued.requestId !== request.requestId),
      ]);
      setFailed({ requestId: request.requestId, words: errorMessage(failure, t) });
    }
  };

  const chooseAnother = async () => {
    if (!request) return;
    setFailed(null);
    try {
      if (await chooseOutputLocation()) {
        setQueue((current) => current.filter((queued) => queued.requestId !== request.requestId));
      }
    } catch (failure) {
      setFailed({ requestId: request.requestId, words: errorMessage(failure, t) });
    }
  };

  return (
    <dialog
      ref={dialog}
      data-testid="file-write-dialog"
      data-kind={request?.kind}
      aria-labelledby="file-write-title"
      onCancel={(event) => {
        event.preventDefault();
        if (request?.kind === "output-location") void respond(false);
      }}
      className={`${dialogClass} w-[30rem]`}
    >
      {request?.kind === "output-location" && (
        <div className={dialogBodyClass}>
          <h2 id="file-write-title" className={dialogTitleClass}>
            {t("fileWrite.location.title")}
          </h2>
          <p data-testid="file-write-unusable" className={dialogTextClass}>
            {t(
              request.problem === "missing"
                ? "fileWrite.location.missing"
                : "fileWrite.location.notWritable",
              { name: request.fileName, folder: defaultFolderLabel(t) },
            )}
          </p>
          {problem && (
            <ProblemLine testId="file-write-problem">
              {t("fileWrite.location.failed", { reason: problem })}
            </ProblemLine>
          )}
          <div className={dialogActionsClass}>
            <button
              ref={decline}
              type="button"
              data-testid="file-write-cancel"
              onClick={() => void respond(false)}
              className={buttonClass}
            >
              {t("fileWrite.location.cancel")}
            </button>
            <button
              type="button"
              data-testid="file-write-choose"
              onClick={() => void chooseAnother()}
              className={primaryButtonClass}
            >
              {t("fileWrite.location.choose")}
            </button>
          </div>
        </div>
      )}
      {request?.kind === "linked-folder" && (
        <div className={dialogBodyClass}>
          <h2 id="file-write-title" className={dialogTitleClass}>
            {t("fileWrite.linked.title", { folder: folderName(request.linkedFolderPath) })}
          </h2>
          <p className={dialogTextClass}>
            {t("fileWrite.linked.body", {
              folder: folderName(request.linkedFolderPath),
              name: request.fileName,
            })}
          </p>
          <p className={dialogTextClass}>{t("fileWrite.linked.safe")}</p>
          <FolderPath path={request.linkedFolderPath} testId="file-write-linked-folder" />
          <p className={hintClass}>{t("fileWrite.linked.note")}</p>
          {problem && <ProblemLine testId="file-write-problem">{problem}</ProblemLine>}
          <div className={dialogActionsClass}>
            <button
              ref={decline}
              type="button"
              data-testid="file-write-deny"
              onClick={() => void respond(false)}
              className={buttonClass}
            >
              {t("fileWrite.linked.deny")}
            </button>
            <button
              type="button"
              data-testid="file-write-allow"
              onClick={(event) => {
                if (!repeatedClick(event)) void respond(true);
              }}
              className={primaryButtonClass}
            >
              {t("fileWrite.linked.allow")}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

/** The folder a question is about, in a box on its own line. */
function FolderPath({ path, testId }: { path: string; testId: string }) {
  return (
    <PathText
      path={path}
      testId={testId}
      className="rounded-md border border-rule bg-frame px-3 py-2 font-mono text-ui leading-5 text-ink-secondary"
    />
  );
}
