import { useCallback, useRef, useState } from "react";
import type { SettingsPatch } from "../../../../core/api";
import { settingSaveMessage } from "../../errors";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { ProblemLine } from "../ProblemLine";

export interface SettingSaveFailure {
  error: unknown;
}

/**
 * Saves a setting inside Settings and keeps any save failure in place beside the row that failed,
 * rather than sending it to a floating corner notice (#2008; DESIGN.md, Problems).
 */
export function useSettingSave() {
  const [failed, setFailed] = useState<SettingSaveFailure | null>(null);
  const generation = useRef(0);

  const run = useCallback(
    async (action: () => Promise<void>, onFailed?: () => void): Promise<boolean> => {
      const current = ++generation.current;
      setFailed(null);
      try {
        await action();
        return true;
      } catch (error) {
        console.error(error);
        if (current === generation.current) {
          setFailed({ error });
          onFailed?.();
        }
        return false;
      }
    },
    [],
  );

  const save = useCallback(
    (patch: SettingsPatch, onFailed?: () => void): Promise<boolean> =>
      run(async () => {
        const store = useAppStore.getState();
        const persist = store.saveSettings ?? store.updateSettings;
        await persist(patch);
      }, onFailed),
    [run],
  );

  const clear = useCallback(() => {
    generation.current += 1;
    setFailed(null);
  }, []);

  return { failed, save, run, clear };
}

export function SettingSaveProblem({
  failed,
  setting,
  testId = "setting-save-problem",
  className = "",
}: {
  failed: SettingSaveFailure | null;
  setting: string;
  testId?: string;
  className?: string;
}) {
  const t = useT();
  if (!failed) return null;
  return (
    <ProblemLine testId={testId} className={className}>
      {settingSaveMessage(failed.error, setting, t)}
    </ProblemLine>
  );
}
