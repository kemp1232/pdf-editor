import { useEffect, useState, type RefObject } from 'react';

/**
 * True while `target` intersects `root` expanded by `rootMargin` (e.g. "100% 0px").
 * Waits for `root` to exist, so pass the scroll container from a callback ref / state.
 */
export function useIntersection(
  target: RefObject<Element | null>,
  root: Element | null,
  rootMargin: string,
): boolean {
  const [intersecting, setIntersecting] = useState(false);

  useEffect(() => {
    const element = target.current;
    if (!element || !root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setIntersecting(entry.isIntersecting);
      },
      { root, rootMargin, threshold: 0 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [target, root, rootMargin]);

  return intersecting;
}
