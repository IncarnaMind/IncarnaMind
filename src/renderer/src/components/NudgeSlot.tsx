import { chooseNudge } from "../nudges";
import { useAppStore } from "../store";
import { useUpdateOffer } from "../updateOffer";
import { UpdateCard } from "./UpdateCard";
import { UsageDataCard } from "./UsageDataCard";

export function NudgeSlot() {
  const update = useUpdateOffer();
  const nudge = useAppStore((state) => chooseNudge(state, update));
  if (nudge === "usage-data") return <UsageDataCard />;
  return nudge === "update" && update ? <UpdateCard offer={update} /> : null;
}
