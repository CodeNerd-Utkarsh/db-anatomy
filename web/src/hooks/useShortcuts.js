import { useEffect, useRef } from 'react';
import { matchShortcut } from '../shortcuts.js';

/**
 * Handle some of the shortcuts in web/src/shortcuts.js while this component is mounted.
 * Several components can each handle their own: App the global ones, RightPanel its tabs
 * and the trace player. While a modal dialog is open, its own keys win and these are off.
 *
 * @param {Record<string, (() => void) | null | undefined>} handlers  shortcut id → what to do
 */
export function useShortcuts(handlers) {
  // Keep the latest handlers without re-adding the listener on every render.
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const onKey = (/** @type {KeyboardEvent} */ e) => {
      if (document.querySelector('dialog[open]')) return;
      const id = matchShortcut(e);
      const run = id && latest.current[id];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
