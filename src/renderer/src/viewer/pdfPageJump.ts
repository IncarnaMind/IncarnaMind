import { type RefObject, useCallback, useRef, useState } from "react";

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
  const pendingJump = useRef<{ page: number; fromScrollTop: number } | null>(null);

  const cancelJump = useCallback(() => {
    const pending = pendingJump.current;
    pendingJump.current = null;
    if (pending && !drawnPages.current.has(pending.page)) {
      setPreRenderPages((previous) => {
        if (!previous.has(pending.page)) return previous;
        const next = new Set(previous);
        next.delete(pending.page);
        return next;
      });
    }
  }, []);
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
      pendingJump.current = { page: target, fromScrollTop: container.scrollTop };
      setPreRenderPages(
        (previous) =>
          new Set([...previous].filter((page) => drawnPages.current.has(page)).concat(target)),
      );
    },
    [pageCount, scroller, cancelJump, scrollToPage],
  );
  const onPageDrawn = useCallback(
    (page: number, drawn: boolean) => {
      if (drawn) drawnPages.current.add(page);
      else drawnPages.current.delete(page);
      if (drawn && pendingJump.current?.page === page) {
        const container = scroller.current;
        if (container && Math.abs(container.scrollTop - pendingJump.current.fromScrollTop) > 4) {
          cancelJump();
          setPreRenderPages(new Set());
          keepUsersPlace();
          return;
        }
        pendingJump.current = null;
        if (!onPainted.current(page)) scrollToPage(page);
        setPreRenderPages(new Set([page]));
      }
    },
    [onPainted, scrollToPage, scroller, cancelJump, keepUsersPlace],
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
