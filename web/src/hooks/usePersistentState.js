import { useEffect, useState } from 'react';

/**
 * Like useState, but the value survives a page reload (saved in localStorage).
 * Used for panel sizes and the theme.
 *
 * @template T
 * @param {string} key      localStorage key
 * @param {T} initialValue  used when nothing is saved yet
 * @returns {[T, (value: T) => void]}
 */
export function usePersistentState(key, initialValue) {
  const [value, setValue] = useState(() => {
    const saved = localStorage.getItem(key);
    if (saved === null) return initialValue;
    try {
      return JSON.parse(saved);
    } catch {
      return initialValue; // a value saved by hand or by an older version: start over
    }
  });

  // Save after every change.
  useEffect(() => {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);

  return [value, setValue];
}
