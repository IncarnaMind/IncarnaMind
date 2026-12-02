/**
 * Per-window scroll-follow and "Go to writing" control for streamed Note drafts (#4046).
 * Each mounted `MindTab` owns its own state so two windows viewing the same Note never fight or
 * double-scroll; scrolling up pauses follow immediately and reveals a quiet foot control.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { onDraftGrowth, useHasNoteDraft } from "../noteDrafts";

/** Within this many pixels of the writing bottom counts as following (matches `useThreadScroll`). */
const AT_FOOT_PX = 24;
/** Room kept under the growing line so it stays comfortably above the Note's foot. */
const FOOT_BREATHING_PX = 48;

function targetScrollTopFor(scroller: HTMLElement, draftEl: HTMLElement): number {
  const scrollerRect = scroller.getBoundingClientRect();
  const draftRect = draftEl.getBoundingClientRect();
  const draftBottomInContent = draftRect.bottom - scrollerRect.top + scroller.scrollTop;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  return Math.min(
    maxScroll,
    Math.max(0, draftBottomInContent - scroller.clientHeight + FOOT_BREATHING_PX),
  );
}

function isDraftTailInView(scroller: HTMLElement, draftEl: HTMLElement): boolean {
  const scrollerRect = scroller.getBoundingClientRect();
  const draftRect = draftEl.getBoundingClientRect();
  if (draftRect.height === 0 && draftRect.width === 0) {
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= AT_FOOT_PX;
  }
  return (
    draftRect.bottom <= scrollerRect.bottom + AT_FOOT_PX &&
    draftRect.bottom >= scrollerRect.top - AT_FOOT_PX
  );
}

export function useDraftScrollFollow(
  scroller: HTMLElement | null,
  mindId: string,
): {
  showGoToWriting: boolean;
  goToWriting: () => void;
} {
  const hasDraft = useHasNoteDraft(mindId);
  const [showGoToWriting, setShowGoToWriting] = useState(false);
  const followingRef = useRef(true);
  const programmaticRef = useRef(false);
  const activeElementRef = useRef<HTMLElement | null>(null);

  // Reset when draft ends.
  useEffect(() => {
    if (!hasDraft) {
      activeElementRef.current = null;
      followingRef.current = true;
      setShowGoToWriting(false);
    }
  }, [hasDraft]);

  // Listen to User scroll events on this tab's scroller alone (Case 8 & Case 15).
  useEffect(() => {
    if (!scroller || !hasDraft) return;
    const onScroll = () => {
      if (programmaticRef.current) return;
      const el = activeElementRef.current;
      const atWriting = el
        ? isDraftTailInView(scroller, el)
        : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= AT_FOOT_PX;
      if (!atWriting) {
        followingRef.current = false;
        setShowGoToWriting(true);
      } else {
        followingRef.current = true;
        setShowGoToWriting(false);
      }
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [scroller, hasDraft]);

  // Follow draft DOM growth only while this tab is following.
  useEffect(() => {
    if (!scroller) return;
    let raf = 0;
    const unsub = onDraftGrowth(mindId, (element) => {
      if (!scroller.contains(element)) return;
      const firstForDraft = activeElementRef.current === null;
      activeElementRef.current = element;
      if (firstForDraft) {
        const atStart =
          scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= AT_FOOT_PX ||
          isDraftTailInView(scroller, element);
        followingRef.current = atStart;
        setShowGoToWriting(!atStart);
      }
      if (!followingRef.current) {
        if (!isDraftTailInView(scroller, element)) setShowGoToWriting(true);
        return;
      }
      if (raf !== 0) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = activeElementRef.current;
        if (!el || !followingRef.current) return;
        const nextTop = targetScrollTopFor(scroller, el);
        if (Math.abs(nextTop - scroller.scrollTop) > 1) {
          programmaticRef.current = true;
          scroller.scrollTop = nextTop;
          requestAnimationFrame(() => {
            programmaticRef.current = false;
          });
        }
      });
    });
    return () => {
      unsub();
      if (raf !== 0) cancelAnimationFrame(raf);
    };
  }, [scroller, mindId]);

  const goToWriting = useCallback(() => {
    if (!scroller) return;
    const el = activeElementRef.current;
    followingRef.current = true;
    setShowGoToWriting(false);
    programmaticRef.current = true;
    scroller.scrollTop = el
      ? targetScrollTopFor(scroller, el)
      : Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    requestAnimationFrame(() => {
      programmaticRef.current = false;
    });
  }, [scroller]);

  return { showGoToWriting: hasDraft && showGoToWriting, goToWriting };
}
