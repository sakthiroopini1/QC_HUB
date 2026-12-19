import { useEffect, useRef, useState } from 'react';

/**
 * Prevents loading flicker: only becomes true if `loading` stays true longer than
 * `delayMs` (default 200ms), and once visible stays true for at least `minVisibleMs` (default 400ms).
 */
export function useDelayedLoading(loading, { delayMs = 200, minVisibleMs = 400 } = {}) {
  const [visible, setVisible] = useState(false);
  const shownAtRef = useRef(null);

  useEffect(() => {
    let timer = null;

    if (loading) {
      if (!visible) {
        timer = setTimeout(() => {
          shownAtRef.current = Date.now();
          setVisible(true);
        }, delayMs);
      }
    } else if (visible) {
      const elapsed = shownAtRef.current ? Date.now() - shownAtRef.current : minVisibleMs;
      const remaining = Math.max(0, minVisibleMs - elapsed);
      if (remaining === 0) {
        shownAtRef.current = null;
        setVisible(false);
      } else {
        timer = setTimeout(() => {
          shownAtRef.current = null;
          setVisible(false);
        }, remaining);
      }
    }

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [loading, visible, delayMs, minVisibleMs]);

  return visible;
}
