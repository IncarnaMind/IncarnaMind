import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

export function pageIndexAt(elements: readonly (HTMLElement | null)[], y: number): number {
  let low = 0;
  let high = elements.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    const element = elements[middle];
    if (element && element.offsetTop + element.offsetHeight <= y) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function usePdfPageJump(
  scroller: RefObject<HTMLDivElement | null>,
  pageCount: number,
  scrollToPage: (page: number) => void,
  keepUsersPlace: () => void,
  onPainted: RefObject<(page: number) => boolean>,
) {
  const drawnPages = useRef(new Set<number>());
  const [preRenderPages, setPreRenderPages] = useState<Set<number>>(() => new Set());
  const pendingJump = useRef<{
    page: number;
    fromScrollTop: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);

  useEffect(
    () => () => {
      if (pendingJump.current) clearTimeout(pendingJump.current.timer);
      pendingJump.current = null;
    },
    [],
  );

  const cancelJump = useCallback(() => {
    const pending = pendingJump.current;
    pendingJump.current = null;
    if (pending) clearTimeout(pending.timer);
    if (pending && !drawnPages.current.has(pending.page)) {
      setPreRenderPages((previous) => {
        if (!previous.has(pending.page)) return previous;
        const next = new Set(previous);
        next.delete(pending.page);
        return next;
      });
    }
  }, []);
  const finishJump = useCallback(
    (page: number, painted: boolean) => {
      const pending = pendingJump.current;
      if (!pending || pending.page !== page) return;
      const container = scroller.current;
      if (!container || Math.abs(container.scrollTop - pending.fromScrollTop) > 4) {
        cancelJump();
        setPreRenderPages(new Set());
        keepUsersPlace();
        return;
      }
      clearTimeout(pending.timer);
      pendingJump.current = null;
      if (!painted || !onPainted.current(page)) scrollToPage(page);
      setPreRenderPages(new Set([page]));
    },
    [scroller, cancelJump, keepUsersPlace, onPainted, scrollToPage],
  );
  const jumpToPage = useCallback(
    (page: number) => {
      const target = Math.min(Math.max(page, 1), pageCount);
      const container = scroller.current;
      if (!container) {
        cancelJump();
        return;
      }
      if (drawnPages.current.has(target)) {
        cancelJump();
        scrollToPage(target);
        setPreRenderPages(new Set([target]));
        return;
      }
      cancelJump();
      const timer = setTimeout(() => finishJump(target, false), 300);
      pendingJump.current = { page: target, fromScrollTop: container.scrollTop, timer };
      setPreRenderPages(
        (previous) =>
          new Set([...previous].filter((page) => drawnPages.current.has(page)).concat(target)),
      );
    },
    [pageCount, scroller, cancelJump, scrollToPage, finishJump],
  );
  const onPageDrawn = useCallback(
    (page: number, drawn: boolean, failed = false) => {
      if (drawn) drawnPages.current.add(page);
      else drawnPages.current.delete(page);
      if (pendingJump.current?.page === page && (drawn || failed)) finishJump(page, drawn);
      else if (drawn) onPainted.current(page);
    },
    [finishJump, onPainted],
  );
  const cancelIfMoved = useCallback(
    (scrollTop: number) => {
      if (pendingJump.current && Math.abs(scrollTop - pendingJump.current.fromScrollTop) > 4) {
        cancelJump();
        setPreRenderPages(new Set());
        keepUsersPlace();
      }
    },
    [cancelJump, keepUsersPlace],
  );
  return {
    drawnPages,
    pendingJump,
    preRenderPages,
    setPreRenderPages,
    jumpToPage,
    onPageDrawn,
    cancelJump,
    cancelIfMoved,
  };
}
