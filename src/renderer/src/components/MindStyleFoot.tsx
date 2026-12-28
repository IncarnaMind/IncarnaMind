import { useEffect } from "react";
import { sameStyle } from "../../../shared/mindStyle";
import { toggleCitationNumbers } from "../commands/page";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import {
  clearMindStyleProblem,
  makeDefaultForNewMinds,
  registerStyleMenu,
  useMindStyle,
  useMindStyleProblem,
  useNewMindStyle,
} from "../mindStyles";
import { useAppStore } from "../store";
import { CheckLineIcon } from "./icons";
import { ProblemLine } from "./ProblemLine";
import { menuItemClass, menuItemUnavailableClass, menuRuleClass } from "./ui";

/** Style's foot: what reaches beyond this Note's own look. */
export function MindStyleFoot({
  mindId,
  open = true,
  close,
}: {
  mindId: string;
  open?: boolean;
  close(): void;
}) {
  const t = useT();
  const problem = useMindStyleProblem(mindId);
  useEffect(() => {
    if (!open) return;
    const unregister = registerStyleMenu(mindId);
    return () => {
      unregister();
      clearMindStyleProblem(mindId);
    };
  }, [mindId, open]);
  return (
    <>
      {problem !== null && (
        <ProblemLine
          testId="mind-style-problem"
          className="mx-2 mb-1.5 text-small leading-[18px] text-ink-meta"
        >
          {errorMessage(problem, t)}
        </ProblemLine>
      )}
      <MakeDefault mindId={mindId} close={close} />
      <div className={menuRuleClass} />
      <CitationNumbersChoice />
    </>
  );
}

function MakeDefault({ mindId, close }: { mindId: string; close(): void }) {
  const t = useT();
  const style = useMindStyle(mindId);
  const already = sameStyle(style, useNewMindStyle());
  return (
    <button
      type="button"
      role="menuitem"
      aria-disabled={already || undefined}
      data-testid="mind-style-make-default"
      title={already ? t("mindStyle.makeDefault.already") : undefined}
      onClick={() => {
        if (already) return;
        close();
        void makeDefaultForNewMinds(style);
      }}
      className={`${menuItemClass} ${menuItemUnavailableClass} px-2`}
    >
      <span className="min-w-0 flex-1 truncate">{t("mindStyle.makeDefault")}</span>
    </button>
  );
}

/**
 * Every Note's numbered chips (#4155), ticked while they show. Like a choice of font, it applies
 * at once and leaves the menu open.
 */
function CitationNumbersChoice() {
  const t = useT();
  const shown = useAppStore((state) => state.settings?.user.citationNumbers === true);
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={shown}
      data-testid="mind-style-citation-numbers"
      onClick={() => void toggleCitationNumbers()}
      className={`${menuItemClass} pl-2`}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        {shown && <CheckLineIcon />}
      </span>
      <span className="min-w-0 flex-1 truncate">{t("citation.numbers.show")}</span>
    </button>
  );
}
