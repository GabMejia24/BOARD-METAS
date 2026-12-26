import { useSyncExternalStore } from 'react';

const QUERY = '(min-width: 900px)';

function subscribe(onChange: () => void) {
  const query = window.matchMedia?.(QUERY);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

/** True where there is room for the whole mandala with its text. */
export const useWide = () => useSyncExternalStore(subscribe, () => window.matchMedia?.(QUERY).matches ?? false);
