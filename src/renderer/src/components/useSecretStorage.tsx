import { useCallback, useEffect, useRef, useState } from "react";
import type { SecretStorageStatus } from "../../../core/api";
import { core } from "../core";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import { ProblemLine } from "./ProblemLine";

type Problem = { kind: "load" } | { kind: "accept"; error: unknown };

export function useSecretStorage(resetKey = "", enabled = true) {
  const [storage, setStorage] = useState<SecretStorageStatus | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const generation = useRef(0);
  const retry = useCallback(() => {
    const current = ++generation.current;
    setProblem(null);
    void core.getSecretStorage().then(
      (value) => {
        if (current === generation.current) setStorage(value);
      },
      (error: unknown) => {
        if (current !== generation.current) return;
        console.error(error);
        setStorage(null);
        setProblem({ kind: "load" });
      },
    );
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different target needs a fresh read.
  useEffect(() => {
    if (enabled) retry();
    return () => {
      generation.current += 1;
    };
  }, [resetKey, enabled, retry]);
  const accept = useCallback(async () => {
    const current = ++generation.current;
    setProblem(null);
    try {
      const value = await core.acceptPlainTextSecretStorage();
      if (current !== generation.current) return false;
      setStorage(value);
      return true;
    } catch (error) {
      if (current === generation.current) setProblem({ kind: "accept", error });
      return false;
    }
  }, []);
  return { storage, problem, retry, accept, canKeepKey: storage?.canSave !== false };
}

export function SecretStorageProblem({
  state,
  className = "",
}: {
  state: ReturnType<typeof useSecretStorage>;
  className?: string;
}) {
  const t = useT();
  if (!state.problem) return null;
  return (
    <ProblemLine
      testId="secret-storage-problem"
      className={className}
      action={
        state.problem.kind === "load"
          ? { label: t("remoteConnectors.storage.tryAgain"), onClick: state.retry }
          : undefined
      }
    >
      {state.problem.kind === "load"
        ? t("providers.secrets.readFailed")
        : errorMessage(state.problem.error, t)}
    </ProblemLine>
  );
}
