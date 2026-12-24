import { type RefObject, useCallback, useEffect, useState } from "react";

/**
 * Whether a sideways-scrolling element has more to show in each direction.
 * Pass `updateCanScroll` to the element's `onScroll`; resizes of the element or
 * its content are picked up here.
 */
export function useCanScrollX(ref: RefObject<HTMLElement | null>) {
  const [canScroll, setCanScroll] = useState({ back: false, forward: false });

  const updateCanScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const back = el.scrollLeft > 1;
    const forward = el.scrollLeft < el.scrollWidth - el.clientWidth - 1;
    setCanScroll((prev) =>
      prev.back === back && prev.forward === forward ? prev : { back, forward },
    );
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    updateCanScroll();
    const observer = new ResizeObserver(updateCanScroll);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [ref, updateCanScroll]);

  return { canScroll, updateCanScroll };
}
