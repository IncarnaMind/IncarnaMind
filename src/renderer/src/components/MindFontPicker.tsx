import { type ReactNode, useEffect, useRef, useState } from "react";
import { cssString, familyOf, sameFont } from "../../../shared/mindStyle";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import { chooseFont, installedFamilies, useMindStyle } from "../mindStyles";
import { useAppStore } from "../store";
import { ProblemLine } from "./ProblemLine";
import { SearchPicker } from "./SearchPicker";

export function FontPicker({
  mindId,
  anchor,
  onClose,
}: {
  mindId: string;
  anchor: HTMLButtonElement;
  onClose(): void;
}) {
  const t = useT();
  const { font } = useMindStyle(mindId);
  const [problem, setProblem] = useState<unknown>(null);
  const mounted = useRef(true);
  const saving = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <InstalledFontPicker
      anchor={anchor}
      current={familyOf(font)}
      currentLabel={t("mindStyle.font.current")}
      deferClose
      problem={
        problem !== null ? (
          <ProblemLine
            testId="mind-style-font-problem"
            className="text-small leading-[18px] text-ink-meta"
          >
            {errorMessage(problem, t)}
          </ProblemLine>
        ) : undefined
      }
      onChoose={async (family) => {
        if (saving.current) return false;
        setProblem(null);
        if (sameFont(font, { family })) return true;
        saving.current = true;
        try {
          return await chooseFont(
            mindId,
            { family },
            {
              onError: (error) => {
                if (mounted.current) setProblem(error);
                else useAppStore.getState().reportError(error);
              },
            },
          );
        } finally {
          saving.current = false;
        }
      }}
      onClose={onClose}
      testId="mind-style-font"
    />
  );
}

/** The fonts installed on this computer, each name in its own face, found by typing. */
export function InstalledFontPicker({
  anchor,
  current,
  currentLabel,
  onChoose,
  onClose,
  deferClose,
  problem,
  testId,
}: {
  anchor: HTMLElement;
  current: string | null;
  currentLabel: string;
  onChoose: ((family: string) => void) | ((family: string) => boolean | Promise<boolean>);
  onClose(): void;
  deferClose?: boolean;
  problem?: ReactNode;
  testId: string;
}) {
  const t = useT();
  const [families, setFamilies] = useState<readonly string[] | null>(null);
  useEffect(() => {
    void installedFamilies().then(setFamilies);
  }, []);

  const options = (families ?? []).map((family) => ({
    id: family,
    label: family,
    labelStyle: { fontFamily: `${cssString(family)}, var(--font-system)` },
    data: { "data-font": family },
  }));
  return (
    <SearchPicker<string>
      anchor={anchor}
      title={t("mindStyle.font.pickerTitle")}
      searchLabel={t("mindStyle.font.search")}
      noMatch={(query) =>
        families === null
          ? t("mindStyle.font.loading")
          : families.length === 0
            ? t("mindStyle.font.none")
            : t("mindStyle.font.noMatch", { query })
      }
      options={options}
      current={current ?? undefined}
      currentLabel={currentLabel}
      onChoose={onChoose}
      onClose={onClose}
      deferClose={deferClose}
      problem={problem}
      testId={testId}
      className="w-72"
    />
  );
}
