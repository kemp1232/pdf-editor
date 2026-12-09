import { useEffect, useState } from 'react';

function currentRatio(): number {
  return typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
}

/** window.devicePixelRatio, updated when the window moves to another screen or zooms. */
export function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(currentRatio);

  useEffect(() => {
    let query: MediaQueryList | null = null;
    const update = () => {
      setRatio(currentRatio());
      query?.removeEventListener('change', update);
      query = window.matchMedia(`(resolution: ${currentRatio()}dppx)`);
      query.addEventListener('change', update);
    };
    update();
    return () => query?.removeEventListener('change', update);
  }, []);

  return ratio;
}
