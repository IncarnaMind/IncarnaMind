import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatProvider, OllamaPullProgress, OllamaStatus } from "../../../../core/api";
import { core } from "../../core";
import { errorMessage } from "../../errors";
import { useT } from "../../i18n";
import { localModeChosen } from "../../localMode";
import { useAppStore } from "../../store";
import { useKeepLocal } from "./KeepLocalChoice";

/** `open` resolves null when Ollama's app couldn't be opened; that failure is already reported. */
export function useOllamaStatus() {
  const [status, setStatus] = useState<OllamaStatus | null>(null);
  const [opening, setOpening] = useState(false);
  const [retryComing, setRetryComing] = useState(false);
  const retried = useRef(false);
  const looks = useRef(0);

  const look = useCallback(async () => {
    const mine = ++looks.current;
    setRetryComing(false);
    setStatus(null);
    let found: OllamaStatus;
    try {
      found = await core.detectOllama();
    } catch {
      found = { running: false, baseUrl: "", installed: false, recommendedModel: "" };
    }
    // A look started since says how it is now; an earlier one that ran out of time doesn't (#2302).
    if (mine === looks.current) setStatus(found);
  }, []);

  /** Asks again now as the User asked to, with its own look's second chance again. */
  const detect = useCallback(async () => {
    retried.current = false;
    await look();
  }, [look]);

  useEffect(() => {
    void look();
  }, [look]);

  // A look that ran out of time is tried once more, as a cold app answers faster the second
  // time; after that it settles, saying it wasn't heard from rather than looking for ever.
  useEffect(() => {
    if (status === null || status.running || status.unknown !== true) return;
    if (retried.current) return;
    retried.current = true;
    setRetryComing(true);
    const timer = setTimeout(() => void look(), 1_500);
    return () => clearTimeout(timer);
  }, [status, look]);

  const open = async (): Promise<OllamaStatus | null> => {
    setOpening(true);
    try {
      const opened = await core.openOllama();
      setStatus(opened);
      return opened;
    } catch (failure) {
      useAppStore.getState().reportError(failure);
      return null;
    } finally {
      setOpening(false);
    }
  };

  return { status, opening, retryComing, detect, open };
}

/**
 * Local mode: whether Ollama runs on its default port, and, if it does, one
 * call that pulls the recommended model (with progress) and makes it the
 * default chat model, or, with `keepDefault`, leaves a default there is.
 * `localModeUnasked`: no "Also keep everything on this computer" box is
 * shown, so turning Local mode on is said with the model, and Change.
 */
export function useOllama(
  onSaved: (provider: ChatProvider) => void,
  undoPlace?: string,
  {
    keepDefault = false,
    localModeUnasked = false,
  }: { keepDefault?: boolean; localModeUnasked?: boolean } = {},
) {
  const t = useT();
  const { status, opening, retryComing, detect, open } = useOllamaStatus();
  const [pulling, setPulling] = useState(false);
  const [progress, setProgress] = useState<OllamaPullProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => core.on("ollama.pullProgress", setProgress), []);

  const keepLocal = useKeepLocal(status?.running === true);

  const use = async () => {
    setPulling(true);
    setProgress(null);
    setError(null);
    try {
      const wasOn = (await core.getEmbeddingSettings()).localOnly;
      const provider = await core.selectOllama({
        ...(keepLocal.setUp && { localOnly: keepLocal.checked }),
        ...(keepDefault && { keepDefault }),
      });
      await localModeChosen(
        wasOn,
        undoPlace,
        localModeUnasked ? status?.recommendedModel : undefined,
      );
      onSaved(provider);
    } catch (failure) {
      setError(errorMessage(failure, t));
    } finally {
      setPulling(false);
    }
  };

  return { status, pulling, progress, error, keepLocal, opening, retryComing, detect, open, use };
}

export type Ollama = ReturnType<typeof useOllama>;
