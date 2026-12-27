import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { typedAddresses } from "../../../shared/webAddresses";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import {
  canSaveByHand,
  canTryAgain,
  heldInLocalMode,
  reasonKey,
  siteOf,
  useWebPages,
  type WebPageProblem,
} from "../webPages";
import { DetailsLine } from "./DetailsLine";
import { ProblemLine } from "./ProblemLine";
import { TypingTextarea } from "./TypingTextarea";
import {
  buttonClass,
  checkBoxClass,
  checkHintClass,
  checkRowClass,
  dialogActionsClass,
  dialogBodyClass,
  dialogClass,
  dialogTextClass,
  dialogTitleClass,
  fieldLabelClass,
  inputClass,
  primaryButtonClass,
} from "./ui";
import { useModal } from "./useModal";

/**
 * "Add a web page…": the addresses, one per line, and whether to keep the
 * pages as they look, ticked as Settings say. Once added, it shows how each
 * goes: fetching, added, or why it couldn't be, with "Try again", and closes
 * by itself once every page is added. ⌘↵ (Ctrl+Enter) adds, Esc closes.
 */
export function AddWebPageDialog() {
  const t = useT();
  const open = useWebPages((state) => state.dialogOpen);
  const linked = useWebPages((state) => state.dialogLinked);
  const submitted = useWebPages((state) => state.dialogAddresses);
  const fetching = useWebPages((state) => state.fetching);
  const problems = useWebPages((state) => state.problems);
  const tried = useWebPages((state) => state.tried);
  const close = useWebPages((state) => state.closeDialog);
  const keepByDefault = useAppStore((state) => state.settings?.user.keepWebPageLook === true);
  const addressBox = useRef<HTMLTextAreaElement>(null);
  const dialog = useModal(open, { initialFocus: addressBox });
  const [text, setText] = useState("");
  const [pressed, setPressed] = useState(false);
  const [mixed, setMixed] = useState(false);
  const [keepLook, setKeepLook] = useState(keepByDefault);
  const id = useId();
  const lines = typedAddresses(text);
  const invalid = text.split(/\r?\n/).flatMap((line, index) => {
    const parsed = typedAddresses(line)[0];
    return parsed?.address === null ? [{ line, number: index + 1 }] : [];
  });
  const addresses = lines.flatMap((line) => (line.address ? [line.address] : []));
  const problemOf = (address: string) => problems.find((each) => each.key === address);
  const failedBefore = addresses.flatMap((address) => tried[address] ?? []);
  const byHand = submitted.filter((address) => {
    const problem = problemOf(address);
    return problem !== undefined && canSaveByHand(problem);
  });
  const folderName = useAppStore((state) =>
    linked === null
      ? null
      : (state.library?.groups.find((group) => group.id === linked.folderId)?.name ?? null),
  );
  const allAdded =
    !mixed &&
    submitted.length > 0 &&
    submitted.every((address) => !fetching.includes(address) && !problemOf(address));

  const finish = () => {
    setText("");
    setPressed(false);
    setMixed(false);
    close();
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: closes once, when the last page is added
  useEffect(() => {
    if (open && allAdded) finish();
  }, [open, allAdded]);

  useEffect(() => {
    if (open) setKeepLook(keepByDefault);
  }, [open, keepByDefault]);

  useEffect(() => {
    if (open && linked) setText(linked.addresses.join("\n"));
  }, [open, linked]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    setPressed(true);
    if (addresses.length === 0) return;
    if (invalid.length > 0) {
      setText(invalid.map((line) => line.line).join("\n"));
      setMixed(true);
      void useWebPages.getState().submitDialog(addresses, keepLook);
      return;
    }
    setMixed(false);
    void useWebPages.getState().submitDialog(addresses, keepLook);
  };

  return (
    <dialog
      ref={dialog}
      onClose={finish}
      data-testid="add-web-page-dialog"
      aria-labelledby={`${id}-title`}
      className={`${dialogClass} w-[30rem]`}
    >
      <form className={dialogBodyClass} onSubmit={submit}>
        <h2 id={`${id}-title`} className={dialogTitleClass}>
          {t("webPages.add.title")}
        </h2>
        {submitted.length === 0 || mixed ? (
          <>
            <p className={dialogTextClass}>
              {linked === null
                ? t("webPages.add.note")
                : folderName === null
                  ? t("webPages.add.linked")
                  : t("webPages.add.linked.folder", { folder: folderName })}
            </p>
            <DetailsLine
              testId="add-web-page-fetch"
              className={dialogTextClass}
              details={t(
                keepLook ? "webPages.add.fetch.details.keepLook" : "webPages.add.fetch.details",
              )}
            >
              {t("webPages.add.fetch")}
            </DetailsLine>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-addresses`} className={fieldLabelClass}>
                {t("webPages.add.label")}
              </label>
              <TypingTextarea
                ref={addressBox}
                id={`${id}-addresses`}
                data-testid="add-web-page-addresses"
                value={text}
                rows={linked === null ? 4 : Math.min(12, Math.max(4, linked.addresses.length + 1))}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                placeholder="https://"
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
                }}
                className={`${inputClass} resize-y font-mono text-ui leading-5`}
              />
              {pressed &&
                invalid.map((line) => (
                  <ProblemLine key={line.number} testId="add-web-page-invalid">
                    {t("webPages.add.invalid", { number: line.number })}
                  </ProblemLine>
                ))}
            </div>
            {failedBefore.length > 0 && (
              <ul data-testid="add-web-page-failed-before" className="flex flex-col gap-3">
                {failedBefore.map((problem) => (
                  <FailedBefore key={problem.key} problem={problem} />
                ))}
              </ul>
            )}
            {mixed && submitted.length > 0 && (
              <ul data-testid="add-web-page-results" className="flex flex-col gap-3">
                {submitted.map((address) => (
                  <AddressResult
                    key={address}
                    address={address}
                    fetching={fetching.includes(address)}
                    problem={problemOf(address)}
                  />
                ))}
              </ul>
            )}
            <div className="flex flex-col gap-1">
              <label className={checkRowClass}>
                <input
                  type="checkbox"
                  data-testid="add-web-page-keep-look"
                  checked={keepLook}
                  aria-describedby={`${id}-keep-look`}
                  onChange={(event) => setKeepLook(event.target.checked)}
                  className={checkBoxClass}
                />
                {t("webPages.add.keepLook")}
              </label>
              <p id={`${id}-keep-look`} className={checkHintClass}>
                {t("webPages.keepLook.body")}
              </p>
            </div>
          </>
        ) : (
          <>
            <ul data-testid="add-web-page-results" className="flex flex-col gap-3">
              {submitted.map((address) => (
                <AddressResult
                  key={address}
                  address={address}
                  fetching={fetching.includes(address)}
                  problem={problemOf(address)}
                />
              ))}
            </ul>
            {byHand.length > 0 && (
              <p data-testid="add-web-page-by-hand" className={dialogTextClass}>
                {t(byHand.length === 1 ? "webPages.add.byHand.one" : "webPages.add.byHand")}
              </p>
            )}
          </>
        )}
        <div className={dialogActionsClass}>
          {submitted.length === 0 || mixed ? (
            <>
              <button type="button" onClick={finish} className={buttonClass}>
                {t("webPages.add.cancel")}
              </button>
              <button
                type="submit"
                data-testid="add-web-page-confirm"
                disabled={lines.length === 0}
                className={primaryButtonClass}
              >
                {t("webPages.add.confirm")}
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="add-web-page-done"
              onClick={finish}
              className={buttonClass}
            >
              {t("webPages.add.done")}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** An address the box couldn't add when it was last open, and why. */
function FailedBefore({ problem }: { problem: WebPageProblem }) {
  const t = useT();
  return (
    <li data-address={problem.address} className="min-w-0">
      <span title={problem.address} className="block truncate font-mono text-ui leading-5 text-ink">
        {problem.address}
      </span>
      <ProblemLine role="status" testId="add-web-page-failed-reason" title={problem.message}>
        {t(canTryAgain(problem) ? "webPages.couldNotFetch" : "webPages.notAdded", {
          reason: t(reasonKey(problem.reason)),
        })}
      </ProblemLine>
    </li>
  );
}

function AddressResult({
  address,
  fetching,
  problem,
}: {
  address: string;
  fetching: boolean;
  problem: WebPageProblem | undefined;
}) {
  const t = useT();
  const reason = problem && t(reasonKey(problem.reason));
  return (
    <li data-testid="add-web-page-result" data-address={address} className="min-w-0">
      <div className="flex min-w-0 items-baseline gap-3 text-ui leading-5">
        <span title={address} className="min-w-0 flex-1 truncate font-mono text-ink">
          {address}
        </span>
        {!problem && (
          <span className="shrink-0 text-ink-meta">
            {t(fetching ? "webPages.add.fetching" : "webPages.add.added")}
          </span>
        )}
      </div>
      {problem && reason && heldInLocalMode(problem) && (
        <ProblemLine
          testId="add-web-page-problem"
          action={{
            label: t("webPages.localMode.once"),
            testId: "add-web-page-fetch-once",
            disabled: fetching,
            onClick: () => void useWebPages.getState().tryAgain(problem, true),
          }}
          also={{
            label: t("webPages.localMode.keep"),
            testId: "add-web-page-keep-local",
            onClick: () => useWebPages.getState().dismiss(problem),
          }}
        >
          {t("webPages.localMode", { site: siteOf(problem.address) })}
        </ProblemLine>
      )}
      {problem && reason && !heldInLocalMode(problem) && (
        <ProblemLine
          testId="add-web-page-problem"
          title={problem.message}
          action={
            canTryAgain(problem)
              ? {
                  label: t("webPages.tryAgain"),
                  testId: "add-web-page-try-again",
                  disabled: fetching,
                  onClick: () => void useWebPages.getState().tryAgain(problem),
                }
              : undefined
          }
        >
          {t(canTryAgain(problem) ? "webPages.couldNotFetch" : "webPages.notAdded", { reason })}
        </ProblemLine>
      )}
    </li>
  );
}
