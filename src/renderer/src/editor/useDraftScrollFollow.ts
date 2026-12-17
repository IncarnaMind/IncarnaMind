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

function isAtFoot(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= AT_FOOT_PX;
}

function isDraftTailInView(scroller: HTMLElement, draftEl: HTMLElement): boolean {
  const scrollerRect = scroller.getBoundingClientRect();
  const draftRect = draftEl.getBoundingClientRect();
  if (draftRect.height === 0 && draftRect.width === 0) {
    return isAtFoot(scroller);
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
  const hasDraftRef = useRef(hasDraft);
  hasDraftRef.current = hasDraft;
  const [showGoToWriting, setShowGoToWriting] = useState(false);
  const showGoToWritingRef = useRef(false);
  const setShowGoTo = useCallback((next: boolean) => {
    showGoToWritingRef.current = next;
    setShowGoToWriting(next);
  }, []);
  const followingRef = useRef(false);
  const programmaticRef = useRef(false);
  const activeElementRef = useRef<HTMLElement | null>(null);
  const lastScrollRef = useRef<{ top: number; height: number; atFoot: boolean } | null>(null);

  // Reset when draft ends.
  useEffect(() => {
    if (!hasDraft) {
      activeElementRef.current = null;
      followingRef.current = false;
      setShowGoTo(false);
      if (scroller) {
        lastScrollRef.current = {
          top: scroller.scrollTop,
          height: scroller.scrollHeight,
          atFoot: isAtFoot(scroller),
        };
      }
    }
  }, [hasDraft, scroller, setShowGoTo]);

  // Track foot state before writing starts and permanently pause follow once the User scrolls away.
  useEffect(() => {
    if (!scroller) return;
    lastScrollRef.current = {
      top: scroller.scrollTop,
      height: scroller.scrollHeight,
      atFoot: isAtFoot(scroller),
    };
    const onScroll = () => {
      if (programmaticRef.current) return;
      const atFoot = isAtFoot(scroller);
      lastScrollRef.current = {
        top: scroller.scrollTop,
        height: scroller.scrollHeight,
        atFoot,
      };
      if (!hasDraftRef.current) return;
      if (!atFoot) {
        followingRef.current = false;
      }
      const el = activeElementRef.current;
      const tailInView = el ? isDraftTailInView(scroller, el) : atFoot;
      setShowGoTo(!tailInView);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [scroller, setShowGoTo]);

  // Follow draft DOM growth only if the User was at the Note's foot when writing began.
  useEffect(() => {
    if (!scroller) return;
    let raf = 0;
    const unsub = onDraftGrowth(mindId, (element) => {
      if (!scroller.contains(element)) return;
      const firstForDraft = activeElementRef.current === null;
      activeElementRef.current = element;
      if (firstForDraft) {
        const prev = lastScrollRef.current;
        const wasAtFoot =
          isAtFoot(scroller) ||
          Boolean(
            prev?.atFoot && scroller.scrollTop === prev.top && scroller.scrollHeight > prev.height,
          );
        followingRef.current = wasAtFoot;
        setShowGoTo(!wasAtFoot && !isDraftTailInView(scroller, element));
      }
      // Once the foot control is already shown and follow is paused, skip layout reads on growth.
      if (!followingRef.current && showGoToWritingRef.current) return;
      if (raf !== 0) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const el = activeElementRef.current;
        if (!el) return;
        if (!followingRef.current) {
          if (!showGoToWritingRef.current && !isDraftTailInView(scroller, el)) {
            setShowGoTo(true);
          }
          return;
        }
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
  }, [scroller, mindId, setShowGoTo]);

  const goToWriting = useCallback(() => {
    if (!scroller) return;
    const el = activeElementRef.current;
    setShowGoTo(false);
    programmaticRef.current = true;
    scroller.scrollTop = el
      ? targetScrollTopFor(scroller, el)
      : Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    requestAnimationFrame(() => {
      programmaticRef.current = false;
    });
  }, [scroller, setShowGoTo]);

  return { showGoToWriting: hasDraft && showGoToWriting, goToWriting };
}
