import { useCallback, useEffect, useRef, useState } from "react";
import type { OllamaStatus } from "../../../../core/api";
import { core } from "../../core";
import { useAppStore } from "../../store";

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
