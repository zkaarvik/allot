import { type RefObject, useEffect, useState } from "react";

/** Whether an element has scrolled up behind the bar at the top of the screen: above a line `line` px down it. */
export function useScrolledPast(element: RefObject<HTMLElement | null>, line = 0): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (!element.current) return;
    // This runs only as the element crosses that line, when one shorter than that can still be wholly on the
    // screen, so it's compared with the line and not with the top of the screen.
    const observer = new IntersectionObserver(
      ([entry]) => entry && setPast(!entry.isIntersecting && entry.boundingClientRect.top < line),
      {
        rootMargin: `-${line}px 0px 0px`,
      },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element, line]);
  return past;
}
