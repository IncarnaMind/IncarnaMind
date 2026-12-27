import { useEffect, useState } from "react";
import type { JevSettings } from "../../../../core/api";
import { core } from "../../core";
import { logCaught } from "../../errorLog";

export function useJevSettings(): [JevSettings | null, (jev: JevSettings) => void] {
  const [jev, setJev] = useState<JevSettings | null>(null);
  useEffect(() => {
    core.getJevSettings().then(setJev, logCaught);
    return core.on("jev.changed", setJev);
  }, []);
  return [jev, setJev];
}
