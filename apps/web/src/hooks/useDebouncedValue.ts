import { useEffect, useState } from 'react';

/** UI-only debounce (e.g. re-quote 300 ms after the last cart edit). Not for business deadlines. */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}
