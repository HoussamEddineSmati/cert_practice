import { useEffect, type RefObject } from 'react';

/** Publishes the bottom bar's real height, so focused content is never scrolled underneath it. */
export function useBarHeight(bar: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = bar.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('--exam-bar-height', `${element.offsetHeight}px`));
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--exam-bar-height');
    };
  }, [bar]);
}
