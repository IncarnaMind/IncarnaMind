import { useEffect, useState } from "react";
import type { UpdateOffer } from "../../shared/bridge";
import { files } from "./core";

/** The update the main process offers this window now (#1042); null when none, or while busy. */
export function useUpdateOffer(): UpdateOffer | null {
  const [offer, setOffer] = useState<UpdateOffer | null>(null);
  useEffect(() => files.onUpdateOffer(setOffer), []);
  return offer;
}
