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
    return saved === null ? initialValue : JSON.parse(saved);
  });

  // Save after every change.
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);

  return [value, setValue];
}
