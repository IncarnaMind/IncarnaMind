import { useEffect, useRef, useState } from "react";
import { shownAddress } from "../../../shared/linkAddress";
import { TipPopover } from "./TipPopover";
import { useTip } from "./useTip";

const linkAt = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLAnchorElement>("a[href]") : null;

/** Where the link under the pointer goes, whatever its words say, for every link in the window. */
export function LinkAddress() {
  const trigger = useRef<HTMLAnchorElement | null>(null);
  const [link, setLink] = useState<HTMLAnchorElement | null>(null);
  const tip = useTip(trigger);
  const { point, leave, show, blur, quiet } = tip;

  useEffect(() => {
    // A dialog that opens on its first link says nothing of it: only the User's own Tab does.
    let tabbed = false;
    const key = (event: KeyboardEvent) => {
      tabbed = event.key === "Tab";
    };
    const move = (event: PointerEvent) => {
      const under = linkAt(event.target);
      if (under !== trigger.current) {
        if (trigger.current) leave();
        trigger.current = under;
        if (under) setLink(under);
      }
      if (under) point();
    };
    const focus = (event: FocusEvent) => {
      const focused = linkAt(event.target);
      if (!focused || focused !== event.target || !tabbed) return;
      trigger.current = focused;
      setLink(focused);
      blur();
      show();
    };
    const unfocus = (event: FocusEvent) => {
      if (event.target === trigger.current) blur();
    };
    const press = (event: PointerEvent) => {
      tabbed = false;
      if (linkAt(event.target)) quiet();
    };
    document.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", unfocus);
    return () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", unfocus);
    };
  }, [point, leave, show, blur, quiet]);

  if (!tip.shown || !link?.isConnected) return null;
  // Beside the cursor in a Note's link, its own bubble says the address.
  const said = document.querySelector(".link-bubble-address")?.textContent;
  if (said === link.getAttribute("href")) return null;
  const address = shownAddress(link.href);
  if (address === null) return null;
  return (
    <TipPopover anchor={link} tip={tip} inert>
      <span data-testid="link-address" dir="ltr" className="line-clamp-3 break-all">
        {address}
      </span>
    </TipPopover>
  );
}
